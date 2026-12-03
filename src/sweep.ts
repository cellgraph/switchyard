import {
  type AgentResult,
  parseClaudeOutput,
  parseCodexOutput,
  readResult,
  resultSchema,
  turnCommand,
} from "./agents.ts";
import type { Config } from "./config.ts";
import { type Action, decide } from "./decide.ts";
import type { Checks, GitHub, OpenPullRequest } from "./github.ts";
import { notification, send } from "./notify.ts";
import { prompt } from "./prompts.ts";
import type { Rex } from "./rex.ts";
import type { Store, TurnRecord, Workflow } from "./store.ts";

/**
 * One reconciliation pass: read GitHub, settle finished turns, take each workflow's next step
 * and deliver pending notifications. Every step is safe to repeat after a restart.
 */
export class Controller {
  readonly #config: Config;
  readonly #store: Store;
  readonly #github: GitHub;
  readonly #rex: Rex;

  constructor(config: Config, store: Store, github: GitHub, rex: Rex) {
    this.#config = config;
    this.#store = store;
    this.#github = github;
    this.#rex = rex;
  }

  async sweep() {
    await this.readRepositories();
    for (const turn of this.#store.runningTurns()) {
      await this.#attempt(`settle turn ${turn.id}`, () => this.#settle(turn));
    }
    for (const workflow of this.#store.workflows()) {
      await this.#attempt(`advance ${workflow.repository}#${workflow.number}`, () =>
        this.#advance(workflow),
      );
    }
    await this.#notify();
  }

  /** Runs one step. A failed step is logged and tried again on the next sweep. */
  async #attempt(step: string, body: () => Promise<void>) {
    try {
      await body();
    } catch (error) {
      log({ event: "step_failed", step, error: message(error) });
    } finally {
      if (this.#github.rateLimit !== null) this.#store.recordRateLimit(this.#github.rateLimit);
    }
  }

  /**
   * Reads each enabled repository's open PRs and ends the workflows of closed ones. A repository
   * removed from the configuration ends all its workflows.
   */
  async readRepositories() {
    const enabled = new Set(this.#config.repositories);
    for (const repository of new Set(this.#store.workflows().map((w) => w.repository))) {
      if (!enabled.has(repository)) this.#record(repository, []);
    }
    for (const repository of this.#config.repositories) {
      try {
        // PRs from forks aren't eligible for the workflow.
        const pullRequests = await this.#github.openPullRequests(repository);
        this.#record(
          repository,
          pullRequests.filter((pr) => pr.sameRepository),
        );
      } catch (error) {
        this.#store.recordError(repository, message(error));
        log({ event: "sweep_failed", repository, error: message(error) });
      } finally {
        if (this.#github.rateLimit !== null) this.#store.recordRateLimit(this.#github.rateLimit);
      }
    }
  }

  /** Records a repository's open PRs. Settling stops the running turns of ended workflows. */
  #record(repository: string, pullRequests: OpenPullRequest[]) {
    for (const workflow of this.#store.recordSweep(repository, pullRequests)) {
      log({ event: "workflow_ended", repository, number: workflow.number });
    }
  }

  /**
   * Kills a turn and records it as unknown, so its workflow retries it if it still applies. If
   * the kill fails, the turn stays running and a later sweep stops it again.
   */
  async #stop(turn: TurnRecord, reason: string) {
    if (turn.session !== null) await this.#rex.kill(turn.session);
    this.#store.finishTurn(turn.id, "unknown", null, reason);
    log({ event: "turn_stopped", turn: turn.id, reason });
  }

  /** Records the outcome of a turn whose block has closed, and stops turns of ended workflows. */
  async #settle(turn: TurnRecord) {
    if (!this.#store.workflows(turn.repository).some((w) => w.number === turn.number)) {
      await this.#stop(turn, "The workflow ended");
      return;
    }
    // A turn without a block was interrupted while it started, or its cleanup failed.
    if (turn.session === null || turn.block === null) {
      await this.#stop(turn, "The turn didn't start");
      return;
    }
    if (await this.#rex.running(turn.session, turn.block)) return;
    const files = await this.#rex.collect(turn.id, turn.session, ["exit", "output", "stderr"]);
    // Until the session is killed, a failed step here is repeated on the next sweep.
    const [state, result, error] = await this.#outcome(turn, files);
    await this.#rex.kill(turn.session);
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
  ): Promise<["succeeded" | "failed" | "unknown", AgentResult | null, string | null]> {
    const exit = files.exit?.trim() ?? null;
    if (exit === null) return ["unknown", null, "The turn ended without an exit status"];
    const provider = this.#config[turn.role].provider;
    const parsed = (provider === "claude" ? parseClaudeOutput : parseCodexOutput)(
      files.output ?? "",
    );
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
      // A review counts only if GitHub shows it, by the agent, on the commit it names.
      const review = (await this.#github.reviews(turn.repository, turn.number)).find(
        (entry) => entry.id === result.reviewId,
      );
      if (review?.author !== this.#config.agentLogin || review.commitId !== result.headSha) {
        return [
          "failed",
          result,
          `Review ${result.reviewId} isn't an agent review of ${result.headSha}`,
        ];
      }
      this.#store.recordReview({
        repository: turn.repository,
        number: turn.number,
        headSha: result.headSha,
        reviewId: result.reviewId,
        outcome: result.outcome,
        turnId: turn.id,
      });
    }
    return ["succeeded", result, null];
  }

  async #advance(workflow: Workflow) {
    // CI is read fresh whenever it decides the next step, because a rerun job can change its
    // result without a new head.
    let checks: Checks | null = null;
    // Reading checks or interrupting a turn changes the situation, so decide again.
    for (let step = 0; step < 3; step++) {
      const turns = this.#store.turns(workflow);
      const action = decide({
        now: new Date().toISOString(),
        pr: { headSha: workflow.headSha, draft: workflow.draft },
        paused: workflow.pause !== null,
        turns,
        review: this.#store.latestReview(workflow.repository, workflow.number, workflow.headSha),
        checks,
        runningTurns: this.#store.runningTurns().length,
        limits: this.#config,
      });
      if (action.kind === "read-checks") {
        checks = await this.#github.checks(workflow.repository, workflow.headSha);
        if (this.#github.rateLimit !== null) this.#store.recordRateLimit(this.#github.rateLimit);
        continue;
      }
      if (action.kind === "interrupt") {
        const turn = turns.find((entry) => entry.id === action.turnId)!;
        await this.#stop(turn, `Timed out after ${this.#config.turnTimeoutMinutes} minutes`);
        continue;
      }
      await this.#act(workflow, action);
      return;
    }
  }

  async #act(workflow: Workflow, action: Exclude<Action, { kind: "read-checks" | "interrupt" }>) {
    const { repository, number } = workflow;
    switch (action.kind) {
      case "wait":
        if (workflow.pause === null) this.#store.setState(repository, number, action.why);
        return;
      case "ready":
        if (workflow.state !== "ready")
          log({ event: "ready", repository, number, head: workflow.headSha });
        this.#store.setState(repository, number, "ready");
        return;
      case "pause":
        this.#store.pause(repository, number, action.pause);
        log({ event: "paused", repository, number, pause: action.pause });
        return;
      case "dispatch": {
        const deadline = new Date(
          Date.now() + this.#config.turnTimeoutMinutes * 60_000,
        ).toISOString();
        const id = this.#store.startTurn({
          repository,
          number,
          ...action,
          headSha: workflow.headSha,
          deadline,
        });
        this.#store.setState(repository, number, `${action.role} running`);
        const agent = this.#config[action.role];
        let session: string | null = null;
        try {
          const started = await this.#rex.start(
            id,
            {
              "prompt.md": prompt(action.role, {
                repository,
                number,
                url: workflow.url,
                headSha: workflow.headSha,
                ...action,
              }),
              "schema.json": JSON.stringify(resultSchema(action.role)),
            },
            turnCommand(agent),
            (created) => {
              session = created;
              this.#store.setTurnSession(id, created, null);
            },
          );
          this.#store.setTurnSession(id, started.session, started.block);
          log({
            event: "turn_started",
            turn: id,
            repository,
            number,
            role: action.role,
            attempt: action.attempt,
          });
        } catch (error) {
          // If the kill fails too, the turn stays running with its session, and settling
          // stops it on a later sweep.
          if (session !== null) await this.#rex.kill(session);
          this.#store.finishTurn(id, "failed", null, `Couldn't start the turn: ${message(error)}`);
          throw error;
        }
      }
    }
  }

  async #notify() {
    for (const workflow of this.#store.workflows()) {
      if (workflow.pause === null || workflow.notifiedAt !== null || workflow.pausedAt === null)
        continue;
      await this.#attempt(`notify ${workflow.repository}#${workflow.number}`, async () => {
        await send(
          this.#config.notifyUrl,
          notification(workflow.pause!, workflow.pausedAt!, this.#config.timeZone, workflow),
        );
        this.#store.markNotified(workflow.repository, workflow.number);
        log({
          event: "notified",
          repository: workflow.repository,
          number: workflow.number,
          pause: workflow.pause,
        });
      });
    }
  }
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function log(entry: Record<string, unknown>) {
  console.log(JSON.stringify({ time: new Date().toISOString(), ...entry }));
}
