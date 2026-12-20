import {
  type EngineerResult,
  parseClaudeOutput,
  parseCodexOutput,
  parseOpenCodeOutput,
  readResult,
  resultSchema,
  turnCommand,
  turnPrompt,
} from "./engineers.ts";
import {
  type Config,
  type EngineerChoice,
  configuredEngineer,
  fullEnvironments,
  roleEngineer,
} from "./config.ts";
import {
  type Action,
  decide,
  decideIssue,
  decidePlan,
  optInLabel,
  type PlanAction,
  workedOn,
} from "./decide.ts";
import type { GitHub, OpenPullRequest } from "./github.ts";
import { comment, type Event, lowDiskNotification, notification, send } from "./notify.ts";
import { type Increment, incrementBranch, planIncrement, planNotes, planTitle } from "./plan.ts";
import { issueBranch } from "./issue.ts";
import { incrementPrompt, issuePrompt, prompt, type TurnContext } from "./prompts.ts";
import { type Rex, turnDirectory } from "./rex.ts";
import type { IssueRun, Plan, Store, TurnRecord, Workflow } from "./store.ts";

/**
 * One reconciliation pass: read GitHub, settle finished turns, take each workflow's next step
 * and deliver pending notifications. Every step is safe to repeat after a restart.
 */
export class Dispatcher {
  readonly #config: Config;
  readonly #store: Store;
  readonly #github: GitHub;
  /** A Rex client for each configured environment, by name. */
  readonly #rexes: ReadonlyMap<string, Rex>;
  /** Each repository's open PRs as this sweep read them. */
  readonly #open = new Map<string, OpenPullRequest[]>();
  /** The descriptions of open issues whose runs have no PR yet, as this sweep read them. */
  readonly #issueBodies = new Map<string, string>();
  /** Whether a step of this sweep that succeeded committed a transition. */
  #changed = false;

  constructor(config: Config, store: Store, github: GitHub, rexes: ReadonlyMap<string, Rex>) {
    this.#config = config;
    this.#store = store;
    this.#github = github;
    this.#rexes = rexes;
  }

  /** The Rex client of a turn's environment, or undefined if it's no longer configured. */
  #turnRex(turn: TurnRecord): Rex | undefined {
    return turn.environment === null ? undefined : this.#rexes.get(turn.environment);
  }

  /** For each role in a run with this choice, its engineer's environment if that is full. */
  #full(choice: EngineerChoice | null) {
    return fullEnvironments(this.#config, choice, this.#store.runningTurns());
  }

  /**
   * Returns whether the sweep moved work forward: a step that succeeded settled or started a
   * turn, merged a PR, or changed, paused or ended a workflow, plan or issue run.
   */
  async sweep(): Promise<boolean> {
    this.#changed = false;
    // Before settling, which removes finished turns' clones, so a build that filled the disk
    // is still seen.
    const freeBytes = new Map<string, number>();
    for (const [environment, rex] of this.#rexes) {
      await this.#attempt(`measure free disk in ${environment}`, async () => {
        freeBytes.set(environment, await rex.freeDisk());
      });
    }
    // Counted even when a repository's later request fails: a plan or issue run that ended before
    // it stays ended, so it can't count again on the next sweep.
    const before = this.#store.transitions;
    await this.readRepositories();
    if (this.#store.transitions > before) this.#changed = true;
    for (const turn of this.#store.runningTurns()) {
      await this.#attempt(`settle turn ${turn.id}`, () => this.#settle(turn));
    }
    // Read once for PR and issue advancement: only reading repositories changes issue runs.
    const issues = this.#store.issues();
    for (const workflow of this.#store.workflows()) {
      await this.#attempt(`advance ${workflow.repository}#${workflow.number}`, () =>
        this.#advance(workflow, issues),
      );
    }
    // After the workflows, so an increment merged in this sweep starts the next one at once.
    for (const plan of this.#store.plans()) {
      if (!this.#open.has(plan.repository)) continue;
      await this.#attempt(`advance ${plan.repository} ${plan.branch}`, () =>
        this.#advancePlan(plan),
      );
    }
    for (const issue of issues) {
      // A run whose PR is open still needs its opening turn's deadline checked.
      if (issue.pr === null && !this.#issueBodies.has(issueKey(issue))) continue;
      await this.#attempt(`advance ${issue.repository} issue #${issue.number}`, () =>
        this.#advanceIssue(issue),
      );
    }
    for (const [environment, rex] of this.#rexes) {
      await this.#attempt(`housekeeping in ${environment}`, () =>
        this.#housekeep(environment, rex),
      );
    }
    await this.#notify(freeBytes);
    log({ event: "swept", changed: this.#changed });
    return this.#changed;
  }

  /**
   * Removes turn directories and Codex and OpenCode sessions past the environment's retention
   * period from its engineer VM, at most once an hour. A failed run is tried again on the next
   * sweep.
   */
  async #housekeep(environment: string, rex: Rex) {
    const last = this.#store.housekeeping(environment)?.ranAt;
    if (last != null && Date.now() - Date.parse(last) < housekeepingIntervalMs) return;
    try {
      const run = await rex.housekeep(
        this.#config.environments[environment]!.retentionDays * 24 * 60,
        this.#store
          .runningTurns()
          .filter((turn) => turn.environment === environment)
          .map(turnDirectory),
      );
      this.#store.recordHousekeeping(environment, run);
      log({ event: "housekept", environment, ...run });
    } catch (error) {
      this.#store.recordHousekeepingError(environment, message(error));
      throw error;
    }
  }

  /** Runs one step. A failed step is logged and tried again on the next sweep. */
  async #attempt(step: string, body: () => Promise<void>) {
    const before = this.#store.transitions;
    try {
      await body();
      if (this.#store.transitions > before) this.#changed = true;
    } catch (error) {
      log({ event: "step_failed", step, error: message(error) });
    } finally {
      if (this.#github.rateLimit !== null) this.#store.recordRateLimit(this.#github.rateLimit);
    }
  }

  /**
   * Reads each enabled repository's open PRs, follows each plan's PRs, and ends the workflows of
   * PRs that closed or that Switchyard no longer works on, such as one whose opt-in label was
   * removed. A repository removed from the configuration ends all its workflows, and its
   * plans wait until it's enabled again.
   */
  async readRepositories() {
    this.#open.clear();
    this.#issueBodies.clear();
    const enabled = new Set(this.#config.repositories);
    for (const repository of new Set(this.#store.workflows().map((w) => w.repository))) {
      if (!enabled.has(repository)) this.#record(repository, []);
    }
    for (const repository of this.#config.repositories) {
      try {
        const pullRequests = await this.#github.openPullRequests(repository);
        // Plans first, so a PR that just became a plan's increment PR, or stopped being one, is
        // recorded as such in the same sweep.
        await this.#readPlans(repository, pullRequests);
        await this.#readIssues(repository, pullRequests);
        this.#record(repository, workedOn(pullRequests, this.#store.plans(repository)));
        this.#open.set(repository, pullRequests);
      } catch (error) {
        this.#store.recordError(repository, message(error));
        log({ event: "sweep_failed", repository, error: message(error) });
      } finally {
        if (this.#github.rateLimit !== null) this.#store.recordRateLimit(this.#github.rateLimit);
      }
    }
  }

  /** Records the PRs Switchyard works on. Settling stops the running turns of ended workflows. */
  #record(repository: string, pullRequests: OpenPullRequest[]) {
    for (const workflow of this.#store.recordSweep(repository, pullRequests)) {
      log({ event: "workflow_ended", repository, number: workflow.number });
    }
  }

  /**
   * Matches each plan's current increment to its open PR, and moves the plan on once that PR has
   * merged. A plan ends when its plan-branch PR closes, merged or not.
   */
  async #readPlans(repository: string, pullRequests: OpenPullRequest[]) {
    for (const plan of this.#store.plans(repository)) {
      if (plan.pr !== null) {
        if (!pullRequests.some((pr) => pr.number === plan.pr!.number)) {
          this.#store.endPlan(repository, plan.branch);
          log({ event: "plan_ended", repository, plan: plan.path });
        }
        continue;
      }
      let incrementPr = plan.incrementPr;
      if (incrementPr !== null) {
        const open = pullRequests.find((pr) => pr.number === incrementPr);
        if (
          open === undefined &&
          (await this.#github.pullRequest(repository, incrementPr)).merged
        ) {
          // Usually the merge was Switchyard's own, recorded when it happened.
          this.#store.advancePlan(plan, plan.increment);
          log({ event: "increment_merged", repository, plan: plan.path, number: incrementPr });
          continue;
        }
        // A PR closed without merging, or moved to another base, no longer counts. The
        // increment starts again.
        if (open?.base !== plan.branch) incrementPr = null;
      }
      // The increment's PR comes from its own branch, so a leftover PR from an earlier
      // increment, or one a person opened, isn't taken for it. GitHub allows one open PR per head
      // and base.
      const head = incrementBranch(plan.branch, plan.increment);
      incrementPr ??=
        pullRequests.find((pr) => pr.sameRepository && pr.base === plan.branch && pr.head === head)
          ?.number ?? null;
      if (incrementPr !== plan.incrementPr) this.#store.setIncrementPr(plan, incrementPr);
    }
  }

  /**
   * Matches each issue run to its open PR, and ends runs whose issue closed before their PR
   * opened, or whose PR has closed. Once the PR is open, it's an ordinary labeled PR.
   */
  async #readIssues(repository: string, pullRequests: OpenPullRequest[]) {
    for (const issue of this.#store.issues(repository)) {
      if (issue.pr !== null) {
        if (!pullRequests.some((pr) => pr.number === issue.pr)) {
          this.#store.endIssue(issue);
          log({ event: "issue_run_ended", repository, issue: issue.number, number: issue.pr });
        }
        continue;
      }
      // The PR from the run's own branch counts once it carries the label, so a retry adds a
      // missing label before the run ends.
      const pr = pullRequests.find(
        (pr) =>
          pr.sameRepository &&
          pr.head === issueBranch(issue.number) &&
          pr.base === issue.defaultBranch &&
          pr.labels.includes(optInLabel),
      );
      if (pr !== undefined) {
        this.#store.setIssuePr(issue, pr.number);
        log({ event: "issue_pr_opened", repository, issue: issue.number, number: pr.number });
        continue;
      }
      const current = await this.#github.issue(repository, issue.number);
      if (!current.open) {
        this.#store.endIssue(issue);
        log({ event: "issue_run_ended", repository, issue: issue.number, why: "issue closed" });
        continue;
      }
      this.#issueBodies.set(issueKey(issue), current.body);
    }
  }

  /**
   * Kills a turn and records it as unknown, so its workflow retries it if it still applies. If
   * the kill fails, the turn stays running and a later sweep stops it again. A turn whose
   * environment is no longer configured can't be reached, so it's only recorded.
   */
  async #stop(turn: TurnRecord, reason: string) {
    const rex = this.#turnRex(turn);
    if (rex !== undefined) {
      if (turn.session !== null) await rex.kill(turn.session);
      await rex.clean(turnDirectory(turn));
    }
    this.#store.finishTurn(turn.id, "unknown", null, reason);
    // Counted even when the rest of the step fails: the turn is finished, so it can't count again.
    this.#changed = true;
    log({ event: "turn_stopped", turn: turn.id, reason });
  }

  /** Records the outcome of a turn whose block has closed, and stops turns of ended workflows. */
  async #settle(turn: TurnRecord) {
    const rex = this.#turnRex(turn);
    if (rex === undefined) {
      await this.#stop(turn, `The environment ${turn.environment} is no longer configured`);
      return;
    }
    const [owner, ended] =
      turn.reason === "issue"
        ? [this.#store.issues(turn.repository).some((i) => i.number === turn.number), "issue run"]
        : turn.plan === null
          ? [
              this.#store.workflows(turn.repository).some((w) => w.number === turn.number),
              "workflow",
            ]
          : [this.#store.plans(turn.repository).some((p) => p.branch === turn.plan), "plan"];
    if (!owner) {
      await this.#stop(turn, `The ${ended} ended`);
      return;
    }
    // A turn without a block was interrupted while it started, or its cleanup failed.
    if (turn.session === null || turn.block === null) {
      await this.#stop(turn, "The turn didn't start");
      return;
    }
    if (await rex.running(turn.session, turn.block)) return;
    // Cleaning first keeps the engineer's clones out of the copy back.
    const directory = turnDirectory(turn);
    await rex.clean(directory);
    const files = await rex.collect(directory, turn.session, ["exit", "output", "stderr"]);
    // Until the session is killed, a failed step here is repeated on the next sweep.
    const [state, result, error] = await this.#outcome(turn, files);
    await rex.kill(turn.session);
    this.#store.finishTurn(turn.id, state, result, error);
    log({
      event: "turn_finished",
      turn: turn.id,
      role: turn.role,
      state,
      outcome: result?.outcome,
      error,
    });
  }

  async #outcome(
    turn: TurnRecord,
    files: Record<string, string | null>,
  ): Promise<["succeeded" | "failed" | "unknown", EngineerResult | null, string | null]> {
    const exit = files.exit?.trim() ?? null;
    if (exit === null) return ["unknown", null, "The turn ended without an exit status"];
    const engineer = configuredEngineer(this.#config, turn.engineer);
    if (engineer === undefined) {
      return ["unknown", null, `The engineer ${turn.engineer} is no longer configured`];
    }
    const { provider } = engineer;
    const parse = {
      claude: parseClaudeOutput,
      codex: parseCodexOutput,
      opencode: parseOpenCodeOutput,
    };
    const parsed = parse[provider](files.output ?? "");
    if (!parsed.ok || exit !== "0") {
      const detail = parsed.ok ? (files.stderr ?? "").trim().slice(-300) : parsed.error;
      return ["failed", null, `${provider} exited ${exit}: ${detail}`];
    }
    const result = readResult(turn.role, parsed.value);
    if (typeof result === "string") return ["failed", null, result];
    if (
      "reviewId" in result &&
      result.reviewId !== null &&
      (result.outcome === "clean" || result.outcome === "findings")
    ) {
      // A review counts only if GitHub shows it by the engineer. It counts for the commit GitHub
      // shows it on, which may differ from the head the engineer reported.
      const review = (await this.#github.reviews(turn.repository, turn.number!)).find(
        (entry) => entry.id === result.reviewId,
      );
      if (review?.author !== this.#config.engineerLogin) {
        return ["failed", result, `Review ${result.reviewId} isn't an engineer review`];
      }
      this.#store.recordReview({
        repository: turn.repository,
        number: turn.number!,
        headSha: review.commitId,
        reviewId: result.reviewId,
        outcome: result.outcome,
        turnId: turn.id,
      });
    }
    return ["succeeded", result, null];
  }

  /** The plan whose current increment this workflow's PR is, if any. */
  #incrementPlan(workflow: Workflow, plans: Plan[]): Plan | undefined {
    return plans.find(
      (plan) =>
        plan.pr === null && plan.incrementPr === workflow.number && plan.branch === workflow.base,
    );
  }

  /** The plan a workflow's PR belongs to, as an increment PR or as the plan-branch PR. */
  #planContext(workflow: Workflow, plans: Plan[], increment: Plan | undefined) {
    const plan = increment ?? plans.find((p) => p.pr?.number === workflow.number);
    if (plan === undefined) return null;
    const { path, url, defaultBranch, engineers } = plan;
    const number = increment === undefined ? null : plan.increment;
    return { path, url, defaultBranch, increment: number, engineers };
  }

  /** The issue whose run opened this workflow's PR, if any. */
  #issueContext(workflow: Workflow, issues: IssueRun[]) {
    const issue = issues.find(
      (entry) => entry.repository === workflow.repository && entry.pr === workflow.number,
    );
    if (issue === undefined) return null;
    return { number: issue.number, url: issue.url, engineers: issue.engineers };
  }

  async #advance(workflow: Workflow, issues: IssueRun[]) {
    // CI is read fresh whenever it decides the next step, because a rerun job can change its
    // result without a new head.
    let checksFailed: boolean | null = null;
    // The run this PR belongs to, read once for merging, capacity, the prompt and the engineer
    // choice.
    const plans = this.#store.plans(workflow.repository);
    const plan = this.#incrementPlan(workflow, plans);
    const run = {
      plan: this.#planContext(workflow, plans, plan),
      issue: this.#issueContext(workflow, issues),
    };
    const choice = (run.plan ?? run.issue)?.engineers ?? null;
    // Reading checks or interrupting a turn changes the situation, so decide again.
    for (let step = 0; step < 3; step++) {
      const turns = this.#store.turns(workflow);
      const action = decide({
        now: new Date().toISOString(),
        pr: { headSha: workflow.headSha, draft: workflow.draft },
        increment: plan !== undefined,
        paused: paused(workflow.notice),
        turns,
        review: this.#store.latestReview(workflow.repository, workflow.number, workflow.headSha),
        checksFailed,
        full: this.#full(choice),
        limits: this.#config,
      });
      if (action.kind === "read-checks") {
        checksFailed = await this.#github.checksFailed(workflow.repository, workflow.headSha);
        if (this.#github.rateLimit !== null) this.#store.recordRateLimit(this.#github.rateLimit);
        continue;
      }
      if (action.kind === "interrupt") {
        const turn = turns.find((entry) => entry.id === action.turnId)!;
        await this.#stop(turn, `Timed out after ${this.#config.turnTimeoutMinutes} minutes`);
        continue;
      }
      if (action.kind === "merge") {
        await this.#merge(workflow, plan!);
        return;
      }
      await this.#act(workflow, action, run, choice);
      return;
    }
  }

  /**
   * Merges an increment PR into its plan branch and moves the plan on. When GitHub refuses, for
   * example because the repository's rules require checks that haven't passed yet, the next
   * sweep tries again. (ADR-0009)
   */
  async #merge(workflow: Workflow, plan: Plan) {
    const { repository, number } = workflow;
    try {
      await this.#github.mergeIntoPlanBranch(repository, workflow, plan, this.#config.mergeMethod);
    } catch (error) {
      this.#store.setState(repository, number, `merge refused: ${message(error)}`);
      throw error;
    }
    this.#store.setState(repository, number, "merged");
    this.#store.advancePlan(plan, plan.increment);
    log({ event: "increment_merged", repository, plan: plan.path, number, head: workflow.headSha });
  }

  async #advancePlan(plan: Plan) {
    // Each increment reads its scope from the default branch when it starts, so the operator's
    // latest edits to the plan apply.
    let text: string | null = null;
    let increment: Increment | null = null;
    for (let step = 0; step < 3; step++) {
      const turns = this.#store.planTurns(plan);
      const action: PlanAction = decidePlan({
        now: new Date().toISOString(),
        paused: plan.notice !== null && plan.notice !== "plan-ready",
        finished: plan.pr !== null,
        incrementPr: plan.incrementPr !== null,
        turns,
        hasIncrement: text === null ? null : increment !== null,
        full: this.#full(plan.engineers),
        limits: this.#config,
      });
      const state = (why: string) =>
        this.#store.setPlanState(plan, `increment ${plan.increment}: ${why}`);
      switch (action.kind) {
        case "read-plan":
          text = await this.#github.file(plan.repository, plan.path, plan.defaultBranch);
          increment = planIncrement(text, plan.increment);
          continue;
        case "interrupt": {
          const turn = turns.find((entry) => entry.id === action.turnId)!;
          await this.#stop(turn, `Timed out after ${this.#config.turnTimeoutMinutes} minutes`);
          continue;
        }
        case "wait":
          if (plan.notice === null) state(action.why);
          return;
        case "pause":
          this.#store.pausePlan(plan, action.pause);
          log({
            event: "plan_paused",
            repository: plan.repository,
            plan: plan.path,
            pause: action.pause,
          });
          return;
        case "dispatch":
          state(`${action.role} running`);
          await this.#dispatch(
            {
              repository: plan.repository,
              number: null,
              plan: plan.branch,
              increment: plan.increment,
              headSha: null,
              ...action,
            },
            incrementPrompt({
              ...plan,
              increment: plan.increment,
              text: increment!.text,
              attempt: action.attempt,
            }),
            plan.engineers,
          );
          return;
        case "finish":
          await this.#finish(plan, text!);
          return;
      }
    }
  }

  /** Takes an issue run's next step. Once its PR is open, that's only its opening turn's deadline. */
  async #advanceIssue(issue: IssueRun) {
    for (let step = 0; step < 2; step++) {
      const turns = this.#store.issueTurns(issue);
      const action = decideIssue({
        now: new Date().toISOString(),
        paused: issue.notice !== null,
        pr: issue.pr !== null,
        turns,
        full: this.#full(issue.engineers),
        limits: this.#config,
      });
      switch (action.kind) {
        case "interrupt": {
          const turn = turns.find((entry) => entry.id === action.turnId)!;
          await this.#stop(turn, `Timed out after ${this.#config.turnTimeoutMinutes} minutes`);
          continue;
        }
        case "wait":
          if (issue.notice === null) this.#store.setIssueState(issue, action.why);
          return;
        case "pause":
          this.#store.pauseIssue(issue, action.pause);
          log({
            event: "issue_run_paused",
            repository: issue.repository,
            issue: issue.number,
            pause: action.pause,
          });
          return;
        case "dispatch":
          this.#store.setIssueState(issue, `${action.role} running`);
          await this.#dispatch(
            {
              repository: issue.repository,
              number: issue.number,
              plan: null,
              increment: null,
              headSha: null,
              ...action,
            },
            issuePrompt({
              ...issue,
              body: this.#issueBodies.get(issueKey(issue))!,
              attempt: action.attempt,
            }),
            issue.engineers,
          );
          return;
      }
    }
  }

  /**
   * The PRs merged into a plan branch since the plan started, with their reviews, for the notes
   * for the operator. A rerun of the plan reuses its branch name.
   */
  async #incrementPullRequests({ repository, branch, startedAt }: Plan) {
    const prs = await this.#github.mergedPullRequests(repository, branch);
    return Promise.all(
      prs
        .filter((pr) => pr.mergedAt >= startedAt)
        .map(async (pr) => ({
          ...pr,
          reviews: await this.#github.reviews(repository, pr.number),
        })),
    );
  }

  /** Opens the plan-branch PR to the default branch, unless an earlier sweep already did. */
  async #finish(plan: Plan, text: string) {
    const { repository, branch, defaultBranch } = plan;
    const open = this.#open
      .get(repository)
      ?.find((pr) => pr.head === branch && pr.base === defaultBranch && pr.sameRepository);
    const pr =
      open ??
      (await this.#github.createPullRequest(repository, {
        head: branch,
        base: defaultBranch,
        title: planTitle(text) ?? branch,
        body:
          `Runs [${plan.path}](${plan.url}). Switchyard merged each increment into \`${branch}\` ` +
          `after a clean review. Merging this PR is the operator's decision.` +
          planNotes(await this.#incrementPullRequests(plan)),
      }));
    this.#store.finishPlan(plan, pr);
    log({ event: "plan_ready", repository, plan: plan.path, number: pr.number });
  }

  async #act(
    workflow: Workflow,
    action: Exclude<Action, { kind: "read-checks" | "interrupt" | "merge" }>,
    { plan, issue }: Pick<TurnContext, "plan" | "issue">,
    choice: EngineerChoice | null,
  ) {
    const { repository, number } = workflow;
    switch (action.kind) {
      case "wait":
        if (paused(workflow.notice)) return;
        this.#store.clearReady(repository, number);
        this.#store.setState(repository, number, action.why);
        return;
      case "ready":
        if (workflow.state !== "ready")
          log({ event: "ready", repository, number, head: workflow.headSha });
        // The plan PR's readiness isn't announced: the operator heard about it when it opened.
        if (plan === null) this.#store.markReady(repository, number);
        this.#store.setState(repository, number, "ready");
        return;
      case "pause":
        this.#store.pause(repository, number, action.pause);
        log({ event: "paused", repository, number, pause: action.pause });
        return;
      case "dispatch": {
        this.#store.clearReady(repository, number);
        this.#store.setState(repository, number, `${action.role} running`);
        await this.#dispatch(
          {
            repository,
            number,
            plan: null,
            increment: null,
            headSha: workflow.headSha,
            ...action,
          },
          prompt(action.role, {
            repository,
            number,
            url: workflow.url,
            headSha: workflow.headSha,
            ...action,
            plan,
            issue,
          }),
          choice,
        );
      }
    }
  }

  /**
   * Records a turn and starts it on the engineer VM, as the engineer chosen for its run or the
   * role's default.
   */
  async #dispatch(
    turn: Omit<
      Parameters<Store["startTurn"]>[0],
      "startedAt" | "deadline" | "engineer" | "environment"
    >,
    text: string,
    choice: EngineerChoice | null,
  ) {
    const name = roleEngineer(this.#config, choice, turn.role);
    // loadConfig checks the defaults. A chosen engineer may have left the configuration since.
    const engineer = configuredEngineer(this.#config, name);
    const environment = engineer?.environment ?? null;
    const now = Date.now();
    const startedAt = new Date(now).toISOString();
    const deadline = new Date(now + this.#config.turnTimeoutMinutes * 60_000).toISOString();
    const id = this.#store.startTurn({ ...turn, engineer: name, environment, startedAt, deadline });
    if (engineer === undefined) {
      this.#store.finishTurn(
        id,
        "failed",
        null,
        `The engineer ${name} chosen for this run is no longer configured. ` +
          `Choose another with --${turn.role}`,
      );
      return;
    }
    // loadConfig checks that each engineer's environment is configured.
    const rex = this.#rexes.get(engineer.environment)!;
    let session: string | null = null;
    try {
      const started = await rex.start(
        turnDirectory({ repository: turn.repository, id, startedAt }),
        {
          "prompt.md": turnPrompt(engineer, turn.role, text),
          "schema.json": JSON.stringify(resultSchema(turn.role)),
        },
        turnCommand(engineer),
        (created) => {
          session = created;
          this.#store.setTurnSession(id, created, null);
        },
      );
      this.#store.setTurnSession(id, started.session, started.block);
      log({
        event: "turn_started",
        turn: id,
        repository: turn.repository,
        number: turn.number ?? undefined,
        plan: turn.plan ?? undefined,
        increment: turn.increment ?? undefined,
        role: turn.role,
        engineer: name,
        environment,
        attempt: turn.attempt,
      });
    } catch (error) {
      // If the kill fails too, the turn stays running with its session, and settling
      // stops it on a later sweep.
      if (session !== null) await rex.kill(session);
      this.#store.finishTurn(id, "failed", null, `Couldn't start the turn: ${message(error)}`);
      throw error;
    }
  }

  /**
   * Notifies about each environment's free disk in this sweep once while it's below the
   * environment's threshold. Free disk that wasn't measured leaves the notification as it is.
   * Then delivers each notice's pending notification and PR comment. With notifications off,
   * only the comments go out.
   */
  async #notify(freeBytes: ReadonlyMap<string, number>) {
    const { notifications } = this.#config;
    for (const [environment, free] of freeBytes) {
      const { minFreeDiskGiB } = this.#config.environments[environment]!;
      const notified = this.#store.housekeeping(environment)?.lowDiskNotifiedAt != null;
      const low = free < minFreeDiskGiB * 1024 ** 3;
      if (!low && notified) this.#store.markLowDiskNotified(environment, null);
      if (notifications === null || !low || notified) continue;
      await this.#attempt(`notify low disk in ${environment}`, async () => {
        await send(
          notifications,
          lowDiskNotification(
            new Date().toISOString(),
            this.#config.timeZone,
            environment,
            free,
            minFreeDiskGiB,
          ),
        );
        this.#store.markLowDiskNotified(environment, new Date().toISOString());
        log({ event: "notified", notice: "low-disk", environment, freeBytes: free });
      });
    }
    for (const plan of this.#store.plans()) {
      if (plan.notice === null || plan.noticeAt === null) continue;
      const { repository, path } = plan;
      if (notifications !== null && plan.notifiedAt === null) {
        await this.#attempt(`notify ${repository} ${plan.branch}`, async () => {
          const subject =
            plan.pr === null
              ? { repository, name: path, url: plan.url }
              : { repository, name: `#${plan.pr.number}`, url: plan.pr.url };
          await send(
            notifications,
            notification(plan.notice!, plan.noticeAt!, this.#config.timeZone, subject),
          );
          this.#store.markPlanNotified(plan);
          log({ event: "notified", repository, plan: path, notice: plan.notice });
        });
      }
      if (plan.pr !== null && plan.commentedAt === null) {
        await this.#comment(repository, plan.pr.number, plan.notice, null, () =>
          this.#store.markPlanCommented(plan),
        );
      }
    }
    for (const issue of this.#store.issues()) {
      if (notifications === null) break;
      if (issue.notice === null || issue.noticeAt === null || issue.notifiedAt !== null) continue;
      const { repository, number } = issue;
      await this.#attempt(`notify ${repository} issue #${number}`, async () => {
        await send(
          notifications,
          notification(issue.notice!, issue.noticeAt!, this.#config.timeZone, {
            repository,
            name: `issue #${number}`,
            url: issue.url,
          }),
        );
        this.#store.markIssueNotified(issue);
        log({ event: "notified", repository, issue: number, notice: issue.notice });
      });
    }
    for (const workflow of this.#store.workflows()) {
      if (workflow.notice === null || workflow.noticeAt === null) continue;
      const { repository, number, notice } = workflow;
      if (notifications !== null && workflow.notifiedAt === null) {
        await this.#attempt(`notify ${repository}#${number}`, async () => {
          await send(
            notifications,
            notification(notice, workflow.noticeAt!, this.#config.timeZone, {
              ...workflow,
              name: `#${number}`,
            }),
          );
          this.#store.markNotified(repository, number);
          log({ event: "notified", repository, number, notice });
        });
      }
      if (workflow.commentedAt === null) {
        await this.#comment(
          repository,
          number,
          notice,
          notice === "blocked" ? (this.#store.turns(workflow).at(-1)?.summary ?? null) : null,
          () => this.#store.markCommented(repository, number),
        );
      }
    }
  }

  /**
   * Comments on a PR about an event, mentioning the operator, and records it so that the event
   * gets one comment. A failed comment is tried again on the next sweep.
   */
  async #comment(
    repository: string,
    number: number,
    event: Event,
    summary: string | null,
    record: () => void,
  ) {
    await this.#attempt(`comment on ${repository}#${number}`, async () => {
      await this.#github.comment(
        repository,
        number,
        comment(event, this.#config.operatorLogin, { repository, number }, summary),
      );
      record();
      log({ event: "commented", repository, number, notice: event });
    });
  }
}

const issueKey = (issue: { repository: string; number: number }) =>
  `${issue.repository}#${issue.number}`;

/** Whether a workflow's notice pauses it. A ready PR isn't paused. */
function paused(notice: Event | null) {
  return notice !== null && notice !== "ready";
}

const housekeepingIntervalMs = 60 * 60_000;

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function log(entry: Record<string, unknown>) {
  console.log(JSON.stringify({ time: new Date().toISOString(), ...entry }));
}

/** How many sweeps `serve` runs back to back before it sleeps anyway. */
const maxBackToBackSweeps = 5;

/**
 * Sweeps, then sleeps, forever. After a sweep that changed something, the next one starts at
 * once, so a chain of handoffs goes through without idle waits, up to `maxBackToBackSweeps` in a
 * row. Quiet sweeps keep to the configured interval.
 */
export async function serveLoop(
  sweep: () => Promise<boolean>,
  sleep: () => Promise<unknown>,
): Promise<never> {
  for (let run = 1; ; run++) {
    if ((await sweep()) && run < maxBackToBackSweeps) continue;
    run = 0;
    await sleep();
  }
}
