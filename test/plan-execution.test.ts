import { GitHubTransientError } from "../src/github-app.ts";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import type { createAgentController } from "../src/agent-controller.ts";
import type { AgentResult } from "../src/agent.ts";
import { loadApproval, parseIncrements } from "../src/approved-plan.ts";
import type { PrWorkflowConfig } from "../src/config.ts";
import { createController } from "../src/controller.ts";
import {
  createGitHubReader,
  type PlanGitHubReader,
  type PlanPullRequest,
} from "../src/github-api.ts";
import { GitHubResponseError } from "../src/github-app.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { createPlanCoordinator, planBlockingExecutions } from "../src/plan-execution.ts";
import type { PlanAssignment } from "../src/plan-store.ts";
import { createPrCoordinator } from "../src/pr-workflow.ts";
import { createReconciler } from "../src/reconcile.ts";
import type { createRexExecution } from "../src/rex-execution.ts";
import { WorkflowStore } from "../src/store.ts";

const target = { repository: "cellgraph/fixture", installationId: 42 };
const path = "docs/plans/004-fixture.md";
const revision = "a".repeat(40);
const head = "b".repeat(40);
const mergeSha = "c".repeat(40);
const secondHead = "d".repeat(40);
const blockId = "block:22222222-2222-2222-2222-222222222222";
const markdown = [
  "# Approved fixture",
  "## Increments",
  "### 1. Add the fixture",
  "First scoped change.",
  "### 2. Validate the fixture",
  "Second scoped change.",
  "## Unapproved appendix",
  "Unscoped text.",
].join("\n");
const bytes = Buffer.from(markdown);
const blobSha = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
const config = {
  reviewer: configuredRole("reviewer", 11),
  adjudicator: configuredRole("adjudicator", 12),
  implementer: configuredRole("implementer", 13),
} satisfies PrWorkflowConfig;

function configuredRole(agentName: string, producerId: number) {
  return {
    producerId,
    agent: {
      agentName,
      context: { provider: "codex" as const, workingDirectory: "/fixture" },
      rex: {
        endpoint: "ssh://test@agent.test/run/rex.sock",
        executable: "/opt/rex",
        executor: "/fixture/src/remote-executor.ts",
        node: "/opt/node",
        stateDirectory: "/tmp/agent",
        session: "session:11111111-1111-1111-1111-111111111111",
      },
    },
  };
}

type Execute = ReturnType<typeof createAgentController>["execute"];
type Result = Extract<AgentResult, { outcome: "completed" }>;
const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  cleanups.splice(0).forEach((cleanup) => cleanup());
});

async function fixture(workflowConfig: PrWorkflowConfig = config) {
  const directory = mkdtempSync(join(tmpdir(), "switchyard-plan-"));
  const dbPath = join(directory, "phase-e.sqlite");
  let store = new WorkflowStore(dbPath);
  cleanups.push(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const pulls = new Map<number, PlanPullRequest>();
  const mergeEvidence = new Map<number, Record<string, unknown>>();
  let failMergeRead = false;
  const planReader = createGitHubReader({
    completeReconciliation() {},
    async get({ repository }, _suffix, pullRequest) {
      const pull = pulls.get(pullRequest!)!;
      return {
        data: {
          number: pullRequest,
          state: pull.state,
          draft: pull.draft,
          merged: pull.merged,
          head: { sha: pull.headSha, ref: pull.headRef, repo: { full_name: pull.headRepository } },
          base: { ref: pull.baseRef, repo: { full_name: repository } },
          user: { id: pull.authorId },
          created_at: pull.createdAt,
          merged_at: pull.merge?.mergedAt,
          merged_by: { id: pull.merge?.mergedBy },
        },
        hasNext: false,
      };
    },
    async readPlanMerge({ repository, pullRequest }) {
      if (failMergeRead) throw new GitHubTransientError("Merge query unavailable.");
      return {
        repository: { nameWithOwner: repository, pullRequest: mergeEvidence.get(pullRequest) },
      };
    },
  });
  const reviews = new Map<number, Record<string, unknown>[]>();
  const outputs = new Map<string, Result>();
  const calls: Array<Parameters<Execute>[0]> = [];
  const errors: string[] = [];
  const unsignedCommits = new Set<string>();
  const readBranchActivity = vi.fn<PlanGitHubReader["readBranchActivity"]>(async () => ({
    data: [],
    hasNext: false,
  }));
  const wrongCommitter = new Set<string>();
  const failedChecks = new Set<string>();
  const parents = new Map<string, string>();
  let deferReview = false;
  let processState: "running" | "exited" | "unavailable" = "running";
  let interruptBeforeClaim = false;
  let beforeLaunch: (() => void) | undefined;
  let clock = Date.now() + 1000;
  const timestamp = () => new Date(clock).toISOString();
  const github = {
    readPlanFile: vi.fn(async () => ({ bytes, blobSha })),
    readDefaultBranch: async () => "main",
    completeReconciliation() {},
    async listBranchPullRequests(_: unknown, branch: string) {
      return [...pulls].filter(([, pull]) => pull.headRef === branch).map(([number]) => number);
    },
    async listOpenPullRequests() {
      return [...pulls].filter(([, pull]) => pull.state === "open").map(([number]) => number);
    },
    readPlanPullRequest: planReader.readPlanPullRequest,
    async readPullRequest({ pullRequest }: { pullRequest: number }) {
      return structuredClone(pulls.get(pullRequest)!);
    },
    async readChecks(_: unknown, sha: string) {
      return [
        {
          name: "quality",
          sha,
          outcome: failedChecks.has(sha) ? ("failed" as const) : ("passed" as const),
        },
      ];
    },
    async readReviews({ pullRequest }: { pullRequest: number }) {
      return reviews.get(pullRequest) ?? [];
    },
    async readReviewComments() {
      return [];
    },
    async readIssue() {},
    async readComparison(_: unknown, base: string) {
      return { status: "ahead", base_commit: { sha: base }, merge_base_commit: { sha: base } };
    },
    readBranchActivity,
    async readCommit(_: unknown, sha: string) {
      return {
        sha,
        parents: parents.has(sha) ? [{ sha: parents.get(sha) }] : [],
        committer: { id: wrongCommitter.has(sha) ? 999 : workflowConfig.implementer.producerId },
        commit: { verification: { verified: !unsignedCommits.has(sha) } },
      };
    },
  };

  const approved = await loadApproval(github, target, path, revision);
  const { id } = store.plans().approve(approved);
  const read = () => store.plans().get(id)!;
  const assignment = (increment = 1) => read().increments[increment - 1]!.assignments.at(-1)!;
  const latestId = (selected: PlanAssignment) => selected.executionIds.at(-1)!;

  function finish(executionId: string, structuredOutput: unknown) {
    const agent = store.agentExecutions();
    const execution = agent.get(executionId)!;
    const result = {
      outcome: "completed",
      response: "Fixture transcript",
      structuredOutput,
    } as const;
    outputs.set(executionId, result);
    agent.recordRemote(executionId, {
      outcome: result,
      digest: "fixture-result",
      blockId,
      nativeId: `native-${execution.sessionId}`,
    });
    return result;
  }

  function openPull(selected: PlanAssignment, pullRequest: number, sha: string) {
    pulls.set(pullRequest, {
      headSha: sha,
      state: "open",
      draft: false,
      merged: false,
      headRepository: target.repository,
      headRef: selected.branch,
      baseRef: "main",
      authorId: selected.producerId,
      createdAt: timestamp(),
      merge: null,
    });
  }

  function publish(increment: number, pullRequest: number, sha: string) {
    const selected = assignment(increment);
    openPull(selected, pullRequest, sha);
    finish(latestId(selected), {
      outcome: "published",
      planRevision: revision,
      increment,
      assignmentId: selected.id,
      pullRequest,
      headSha: sha,
      reason: null,
    });
  }

  function merge(pullRequest: number) {
    const pull = pulls.get(pullRequest)!;
    pull.state = "closed";
    pull.merged = true;
    pull.merge = { mergeSha, mergedBy: 71, mergedAt: timestamp() };
    mergeEvidence.set(pullRequest, {
      number: pullRequest,
      merged: true,
      headRefOid: pull.headSha,
      mergedAt: pull.merge.mergedAt,
      mergeCommit: { oid: mergeSha },
    });
  }

  const execute: Execute = async (request) => {
    calls.push(request);
    if (interruptBeforeClaim) throw new Error("Interrupted after reservation.");
    const agent = store.agentExecutions();
    const claim = agent.claim(request);
    if (!claim.claimed) return { execution: claim.execution, session: claim.session };
    const fence = beforeLaunch;
    beforeLaunch = undefined;
    fence?.();
    const launched =
      (await request.confirmLaunch?.()) &&
      agent.authorizeRemoteDispatch(request.id, request.mayLaunch);
    if (!launched) {
      agent.recordRemote(request.id, {
        outcome: { outcome: "not_started", reason: "Launch was fenced." },
      });
      return { execution: agent.get(request.id)!, session: claim.session };
    }
    for (const [pullRequest, pull] of pulls) {
      const workflowId = `${target.repository}#${pullRequest}`;
      const phaseD = store
        .prWorkflows()
        .list(workflowId)
        .find(({ id }) => id === request.assignmentId);
      if (!phaseD) continue;
      if (phaseD.input.role === "implementer") {
        parents.set(secondHead, pull.headSha);
        pull.headSha = secondHead;
        const result = finish(request.id, {
          headSha: phaseD.headSha,
          publishedHeadSha: secondHead,
        });
        return {
          execution: agent.get(request.id)!,
          session: agent.session(claim.session.id)!,
          result,
        };
      }
      expect(phaseD.input.role).toBe("reviewer");
      if (deferReview) return { execution: agent.get(request.id)!, session: claim.session };
      const previousReviews = reviews.get(pullRequest) ?? [];
      const reviewId = 100 + calls.length;
      reviews.set(pullRequest, [
        ...previousReviews,
        {
          id: reviewId,
          commit_id: pull.headSha,
          state: "COMMENTED",
          user: { id: config.reviewer.producerId },
          body: "Review outcome: clean\nValidated.",
          submitted_at: timestamp(),
        },
      ]);
      const result = finish(request.id, {
        headSha: pull.headSha,
        reviewId,
        outcome: "clean",
        findingIds: [],
        resolvedFindingIds: [],
      });
      return {
        execution: agent.get(request.id)!,
        session: agent.session(claim.session.id)!,
        result,
      };
    }
    return { execution: agent.get(request.id)!, session: claim.session };
  };

  const inspect: ReturnType<typeof createRexExecution>["inspect"] = async (id) => {
    const agent = store.agentExecutions();
    const execution = agent.get(id)!;
    const result = outputs.get(id);
    return {
      execution,
      session: agent.session(execution.sessionId)!,
      observation: {
        evidence: result ? "valid" : "unavailable",
        process:
          processState === "exited" ? { state: "exited", exitCode: 1 } : { state: processState },
      },
      ...(result ? { result } : {}),
    };
  };

  let admission = new AbortController();
  function build(closedAdmission = false) {
    const reconcile = createReconciler(store, github, () => ["quality"]);
    const canAdmit = () => !closedAdmission && !admission.signal.aborted;
    const plans = createPlanCoordinator({
      store,
      github,
      execute,
      inspect,
      now: () => clock,
      canAdmit,
    });
    const pr = createPrCoordinator({
      store,
      github,
      reconcile,
      execute,
      inspect,
      now: () => clock,
      canAdmit,
      otherExecutions: () => planBlockingExecutions(store),
    });
    return createController({
      store,
      github,
      reconcile,
      repositories: [target],
      reportError: (message) => errors.push(message),
      coordinate: async (pull) => pr(pull, workflowConfig, undefined, await plans.pullGate(pull)),
      coordinatePlans: () => plans.coordinate(target, workflowConfig),
      admission: admission.signal,
    });
  }

  let controller = build();
  const sweep = () => {
    controller.scheduleSweep();
    return controller.runPass();
  };
  const operate = (action: Parameters<ReturnType<WorkflowStore["plans"]>["operate"]>[1]) =>
    store.plans().operate(id, action);
  return {
    dbPath,
    read,
    assignment,
    latestId,
    openPull,
    publish,
    merge,
    mergeEvidence,
    failMergeRead() {
      failMergeRead = true;
    },
    pulls,
    reviews,
    calls,
    errors,
    sweep,
    reconcilePull(pullRequest: number) {
      controller.notify({ ...target, pullRequest });
      return controller.runPass();
    },
    approved,
    github,
    operate,
    finish,
    unsignedCommits,
    wrongCommitter,
    failedChecks,
    get store() {
      return store;
    },
    setProcess(state: typeof processState) {
      processState = state;
    },
    disconnect() {
      interruptBeforeClaim = true;
    },
    fence(run: () => void) {
      beforeLaunch = run;
    },
    advance(ms: number) {
      clock += ms;
    },
    deferReview(defer = true) {
      deferReview = defer;
    },
    stopAdmission() {
      admission.abort();
    },
    restart(closedAdmission = false) {
      admission = new AbortController();
      store.close();
      store = new WorkflowStore(dbPath);
      interruptBeforeClaim = false;
      controller = build(closedAdmission);
    },
  };
}

it("pins approval to the GitHub commit and blob and snapshots only ordered increment scope", async () => {
  const get = vi.fn(async (_: unknown, request: string) => {
    if (request === `/git/commits/${revision}`) return { data: { sha: revision }, hasNext: false };
    if (request === `/contents/${path}?ref=${revision}`)
      return {
        data: {
          type: "file",
          path,
          encoding: "base64",
          size: bytes.length,
          content: bytes.toString("base64"),
          sha: blobSha,
        },
        hasNext: false,
      };
    if (request.startsWith("/pulls?state=all&head=cellgraph%3Afeat%2Ffixture"))
      return {
        data: [{ number: request.endsWith("page=1") ? 8 : 9 }],
        hasNext: request.endsWith("page=1"),
      };
    return { data: { full_name: "cellgraph/fixture", default_branch: "main" }, hasNext: false };
  });
  const github = createGitHubReader({ get, readPlanMerge: vi.fn(), completeReconciliation() {} });
  await expect(loadApproval(github, target, path, "main")).rejects.toThrow("full 40-character");
  expect(get).not.toHaveBeenCalled();
  const approved = await loadApproval(github, target, path, revision);
  expect(get.mock.calls.map((call) => call[1])).toEqual([
    `/git/commits/${revision}`,
    `/contents/${path}?ref=${revision}`,
    "",
  ]);
  expect(approved).toMatchObject({ revision, blobSha, baseBranch: "main" });
  expect(approved.increments.map(({ scope }) => scope)).toEqual([
    "First scoped change.",
    "Second scoped change.",
  ]);
  await expect(github.listBranchPullRequests(target, "feat/fixture")).resolves.toEqual([8, 9]);
  await expect(
    loadApproval(
      { ...github, readPlanFile: async () => ({ bytes, blobSha: head }) },
      target,
      path,
      revision,
    ),
  ).rejects.toThrow("blob identity");
  expect(() => parseIncrements(markdown.replace("### 2.", "### 3."))).toThrow("consecutive");
  expect(parseIncrements("## Increments\n### 1. Fixture\n~~~md\n### 2. Example\n~~~")).toHaveLength(
    1,
  );
});

it("runs two increments in order through the real Phase D coordinator and waits for exact-head human merges", async () => {
  const f = await fixture();
  await f.sweep();
  const first = f.assignment();
  expect(f.calls).toHaveLength(1);
  expect(f.calls[0]!.prompt).toContain("First scoped change.");
  expect(f.calls[0]!.prompt).not.toContain("Second scoped change.");
  expect(f.calls[0]!.prompt).not.toContain("Unscoped text.");
  await f.sweep();
  expect(f.calls).toHaveLength(1);
  f.publish(1, 5, head);
  f.restart();
  await f.sweep();
  expect(f.calls).toHaveLength(1);
  expect(f.read().increments[0]!.publication).toEqual({
    pullRequest: 5,
    headSha: head,
    source: "native",
  });
  await f.sweep();
  await f.sweep();
  expect(f.store.findWorkflow(target.repository, 5)).toMatchObject({
    state: "ready",
    headSha: head,
  });
  expect(f.calls[1]!.prompt).toContain("First scoped change.");
  expect(f.store.prWorkflows().allowances(`${target.repository}#5`)).toEqual({
    reviews: { reservedOrUsed: 1, authorized: 3 },
    revisions: { reservedOrUsed: 0, authorized: 3 },
  });
  const out = vi.spyOn(console, "info").mockImplementation(() => {});
  const reader = () => {
    throw new Error("Inspection should use the local database.");
  };
  await runPlanCommand(["plan", "attention"], f.dbPath, reader);
  expect(JSON.parse(String(out.mock.lastCall![0]))).toEqual([
    expect.objectContaining({
      increment: 1,
      pullRequest: 5,
      attention: expect.objectContaining({ headSha: head }),
    }),
  ]);
  await f.sweep();
  expect(f.calls).toHaveLength(2);
  f.merge(5);
  const evidence = f.mergeEvidence.get(5)!;
  f.mergeEvidence.set(5, { ...evidence, headRefOid: secondHead });
  await f.sweep();
  expect(f.read().increments[0]!.merge).toBeNull();
  expect(f.read().increments[1]!.assignments).toEqual([]);
  expect(f.calls).toHaveLength(2);
  expect(f.errors).toEqual([]);
  expect(f.read().attention?.reason).toContain("did not corroborate");
  expect(f.store.findWorkflow(target.repository, 5)?.githubStatus).toBe("merged");
  f.mergeEvidence.set(5, evidence);
  f.operate({ kind: "resume", reason: "Restore corroborating evidence." });
  f.restart();
  await f.sweep();
  expect(f.read().increments[0]!.merge).toMatchObject({ headSha: head, mergeSha, mergedBy: 71 });
  expect(f.read().increments[1]!.assignments).toEqual([]);
  await f.sweep();
  expect(f.calls[2]!.prompt).toContain(mergeSha);
  expect(f.calls[2]!.prompt).toContain("Second scoped change.");
  expect(f.calls[2]!.prompt).not.toContain("First scoped change.");
  f.publish(2, 6, secondHead);
  await f.sweep();
  await f.sweep();
  await f.sweep();
  f.merge(6);
  await f.sweep();
  expect(f.read()).toMatchObject({ state: "completed", revision, blobSha });
  expect(f.store.notifications().pending()).toMatchObject([
    { kind: "pr_ready", payload: { increment: 1, assignmentId: first.id, headSha: head } },
    {
      kind: "plan_attention",
      payload: {
        increment: 1,
        headSha: head,
        reason: expect.stringContaining("did not corroborate"),
      },
    },
    { kind: "pr_ready", payload: { increment: 2, headSha: secondHead } },
    { kind: "plan_completed", payload: { increment: 2, headSha: secondHead, mergeSha } },
  ]);
  expect(f.read().history.map(({ kind }) => kind)).toEqual([
    "approved",
    "assigned",
    "associated",
    "attention",
    "resume",
    "merged",
    "assigned",
    "associated",
    "merged",
    "completed",
  ]);
  expect(f.read().increments[0]!.assignments[0]!.id).toBe(first.id);
  expect(f.store.agentExecutions().forAssignment(first.id)).toHaveLength(1);
  expect(f.calls).toHaveLength(4);
  expect(f.errors).toEqual([]);
});

it("recovers an unclaimed reservation on restart and fences a stop issued before launch", async () => {
  const f = await fixture();
  f.disconnect();
  expect(await f.sweep()).toBe(false);
  const reserved = f.assignment();
  expect(f.store.agentExecutions().forAssignment(reserved.id)).toHaveLength(0);
  f.restart();
  f.fence(() => f.operate({ kind: "stop", reason: "Pause before launch." }));
  await f.sweep();
  expect(f.read().state).toBe("stopped");
  expect(f.store.agentExecutions().get(f.latestId(reserved))).toMatchObject({
    status: "not_started",
  });
  f.restart();
  await f.sweep();
  expect(f.calls.map(({ id }) => id)).toEqual([f.latestId(reserved), f.latestId(reserved)]);
  f.operate({ kind: "resume", reason: "Proceed with the approved scope." });
  f.advance(180_000);
  await f.sweep();
  const current = f.assignment();
  expect(current.id).toBe(reserved.id);
  expect(current.executionIds).toHaveLength(2);
  expect(
    f.store
      .agentExecutions()
      .forAssignment(current.id)
      .map(({ status }) => status),
  ).toEqual(["not_started", "running"]);
  await f.sweep();
  expect(f.calls).toHaveLength(3);
});

it("stops associated PR dispatch and resumes into a Phase D revision using the original session", async () => {
  const f = await fixture();
  await f.sweep();
  f.failedChecks.add(head);
  f.publish(1, 5, head);
  await f.sweep();
  f.operate({ kind: "stop", reason: "Pause the associated PR." });
  await f.sweep();
  expect(f.calls).toHaveLength(1);
  f.operate({ kind: "resume", reason: "Start independent review." });
  await f.sweep();
  await f.sweep();
  expect(f.calls).toHaveLength(3);
  const original = f.store.agentExecutions().get(f.latestId(f.assignment()))!;
  expect(f.calls[2]).toMatchObject({ sessionId: original.sessionId });
  expect(f.calls[2]!.prompt).toContain("First scoped change.");
  await f.sweep();
  await f.sweep();
  await f.sweep();
  const workflow = f.store.findWorkflow(target.repository, 5)!;
  expect(workflow).toMatchObject({ state: "ready", headSha: secondHead });
  expect(f.store.prWorkflows().allowances(workflow.id).revisions.reservedOrUsed).toBe(1);
  expect(f.errors).toEqual([]);
});

it("holds unknown execution until an operator points to a verified PR and Rex confirms exit", async () => {
  const f = await fixture();
  await f.sweep();
  const selected = f.assignment();
  f.openPull(selected, 5, head);
  const id = f.latestId(selected);
  f.store.agentExecutions().recordRemote(id, {
    blockId,
    outcome: { outcome: "unknown", reason: "Missing native result." },
  });
  f.setProcess("unavailable");
  f.restart();
  await f.sweep();
  expect(f.read().attention?.reason).toContain("uncertain outcome");
  expect(f.store.notifications().pending()).toMatchObject([
    {
      kind: "plan_attention",
      payload: { assignmentId: selected.id, reason: f.read().attention?.reason },
    },
  ]);
  f.operate({ kind: "retry", assignmentId: selected.id, reason: "Try again." });
  f.operate({ kind: "resume", reason: "Reconcile before retrying." });
  await f.sweep();
  expect(f.calls).toHaveLength(1);
  f.operate({
    kind: "associate",
    assignmentId: selected.id,
    pullRequest: 5,
    headSha: head,
    reason: "Observed the signed publication.",
  });
  f.operate({ kind: "resume", reason: "Verify the association." });
  await f.sweep();
  expect(f.read().state).toBe("attention");
  f.setProcess("exited");
  f.operate({ kind: "resume", reason: "The correlated Rex block has exited." });
  await f.sweep();
  expect(f.read().increments[0]!.publication?.source).toBe("operator");
  expect(f.store.agentExecutions().get(id)?.status).toBe("unknown");
  expect(f.calls).toHaveLength(1);
});

it("holds multiple candidates and invalid evidence, then honors an explicit verified selection", async () => {
  const f = await fixture();
  await f.sweep();
  f.publish(1, 5, head);
  f.pulls.get(5)!.baseRef = "other";
  f.openPull(f.assignment(), 6, secondHead);
  await f.sweep();
  expect(f.read().attention?.reason).toContain("conflicting pull requests");
  expect(f.store.prWorkflows().list(`${target.repository}#5`)).toEqual([]);
  f.operate({
    kind: "associate",
    assignmentId: f.assignment().id,
    pullRequest: 6,
    headSha: secondHead,
    reason: "PR 6 is the reviewed implementation publication.",
  });
  const readCommit = vi.spyOn(f.github, "readCommit");
  f.unsignedCommits.add(secondHead);
  f.wrongCommitter.add(secondHead);
  f.operate({ kind: "resume", reason: "Verify PR 6." });
  await f.sweep();
  expect(f.read().attention?.reason).toContain("lacks verified publication");
  expect(readCommit).toHaveBeenCalledWith(
    { ...target, pullRequest: 6 },
    secondHead,
    undefined,
    "repository",
  );
  expect(f.read().increments[0]!.publication).toBeNull();
  f.wrongCommitter.delete(secondHead);
  f.unsignedCommits.delete(secondHead);
  f.operate({
    kind: "resume",
    reason: "Verified signature and committer identity confirmed by GitHub.",
  });
  await f.sweep();
  await f.sweep();
  expect(f.read().increments[0]!.publication).toMatchObject({ pullRequest: 6, source: "operator" });
  expect(f.assignment().claim).toMatchObject({ pullRequest: 5, headSha: head });
  expect(f.store.prWorkflows().list(`${target.repository}#5`)).toEqual([]);

  await f.sweep();
  expect(f.store.findWorkflow(target.repository, 6)?.state).toBe("ready");
  f.merge(6);
  await f.sweep();
  expect(f.read().increments[0]!.merge?.headSha).toBe(secondHead);
  await f.sweep();
  await f.reconcilePull(5);
  expect(f.store.findWorkflow(target.repository, 5)).toMatchObject({
    githubStatus: "eligible",
    state: "awaiting_review",
  });
  expect(f.store.prWorkflows().list(`${target.repository}#5`)).toEqual([]);
});

it.each([false, true])(
  "rechecks the reserved branch on retry when candidate reappears: %s",
  async (reappears) => {
    const f = await fixture();
    await f.sweep();
    const first = f.assignment();
    f.publish(1, 5, head);
    f.pulls.delete(5);
    f.advance(180_000);
    await f.sweep();
    expect(f.read().attention?.reason).toContain("The reported PR is missing");

    f.operate({ kind: "retry", assignmentId: first.id, reason: "Authorize replacement." });
    f.operate({ kind: "resume", reason: "Recheck GitHub before replacing the assignment." });
    if (reappears) f.openPull(first, 5, head);
    await f.sweep();

    const increment = f.read().increments[0]!;
    expect(increment.assignments).toHaveLength(reappears ? 1 : 2);
    expect(increment.assignments[0]!.claim).toMatchObject({ outcome: "published", pullRequest: 5 });
    if (reappears)
      expect(increment.publication).toMatchObject({ pullRequest: 5, source: "native" });
    else expect(increment.publication).toBeNull();
  },
);

it.each([false, true])(
  "holds a late PR from a superseded assignment when replacement is already associated: %s",
  async (associated) => {
    const f = await fixture();
    await f.sweep();
    const first = f.assignment();
    f.publish(1, 5, head);
    f.pulls.delete(5);
    f.advance(180_000);
    await f.sweep();
    f.operate({ kind: "retry", assignmentId: first.id, reason: "Authorize replacement." });
    f.operate({ kind: "resume", reason: "Proceed with the replacement." });
    await f.sweep();
    f.publish(1, 6, secondHead);
    if (associated) {
      await f.sweep();
      await f.sweep();
      await f.sweep();
      expect(f.store.findWorkflow(target.repository, 6)?.state).toBe("ready");
      f.merge(6);
    }

    f.openPull(first, 5, head);
    f.restart();
    await f.sweep();
    expect(f.read()).toMatchObject({
      state: "attention",
      attention: {
        reason: expect.stringContaining("superseded Implementer assignment"),
        references: expect.arrayContaining([`https://github.com/${target.repository}/pull/5`]),
      },
    });
    expect(f.read().increments[0]!.publication?.pullRequest).toBe(associated ? 6 : undefined);
    expect(f.read().increments[0]!.merge).toBeNull();
    expect(f.read().increments[1]!.assignments).toEqual([]);

    f.pulls.get(5)!.state = "closed";
    f.operate({ kind: "resume", reason: "The superseded PR was closed without merging." });
    await f.sweep();
    expect(f.read().state).toBe("running");
    expect(f.read().increments[0]!.publication?.pullRequest).toBe(6);
    if (associated) {
      expect(f.read().increments[0]!.merge?.headSha).toBe(secondHead);
      await f.sweep();
      f.publish(2, 7, head);
      await f.sweep();
      await f.sweep();
      await f.sweep();
      expect(f.store.findWorkflow(target.repository, 7)?.state).toBe("ready");
      f.merge(7);
      await f.sweep();
      expect(f.read().state).toBe("completed");

      f.pulls.get(5)!.state = "open";
      f.restart();
      const calls = f.calls.length;
      await f.reconcilePull(5);
      await f.sweep();
      expect(f.store.prWorkflows().list(`${target.repository}#5`)).toEqual([]);
      expect(f.store.findWorkflow(target.repository, 5)?.state).toBe("awaiting_review");
      expect(f.calls).toHaveLength(calls);
    }
  },
);

it("withdraws plan handoff on PR-only reconciliation when the base changes at the same head", async () => {
  const f = await fixture();
  await f.sweep();
  f.publish(1, 5, head);
  await f.sweep();
  await f.sweep();
  await f.sweep();
  const workflow = () => f.store.findWorkflow(target.repository, 5);
  expect(workflow()).toMatchObject({ state: "ready", headSha: head });

  f.pulls.get(5)!.baseRef = "other";
  await f.reconcilePull(5);
  expect(f.read().state).toBe("running");
  expect(workflow()).toMatchObject({
    state: "awaiting_review",
    githubStatus: "eligible",
    headSha: head,
  });
  const out = vi.spyOn(console, "info").mockImplementation(() => {});
  const reader = () => {
    throw new Error("Inspection should use the local database.");
  };
  await runPlanCommand(["plan", "attention"], f.dbPath, reader);
  expect(JSON.parse(String(out.mock.lastCall![0]))).toEqual([]);

  f.pulls.get(5)!.baseRef = "main";
  await f.reconcilePull(5);
  expect(workflow()).toMatchObject({ state: "ready", headSha: head });
  expect(f.calls).toHaveLength(2);
});

it("records consequential direction and requires a fresh grant for a terminal assignment", async () => {
  const f = await fixture();
  await f.sweep();
  const first = f.assignment();
  f.finish(f.latestId(first), {
    outcome: "decision_required",
    planRevision: revision,
    increment: 1,
    assignmentId: first.id,
    pullRequest: null,
    headSha: null,
    reason: "Choose the supported data format.",
  });
  await f.sweep();
  expect(f.read().attention?.reason).toContain("Choose the supported data format.");
  expect(f.store.notifications().pending()).toMatchObject([
    {
      kind: "plan_attention",
      payload: { increment: 1, assignmentId: first.id, reason: f.read().attention?.reason },
    },
  ]);
  f.operate({ kind: "direction", reason: "Use the format specified in the approved design." });
  f.operate({ kind: "resume", reason: "Direction recorded." });
  await f.sweep();
  expect(f.calls).toHaveLength(1);
  f.operate({
    kind: "retry",
    assignmentId: first.id,
    reason: "Authorize a new initial assignment.",
  });
  f.operate({ kind: "resume", reason: "Proceed." });
  await f.sweep();
  expect(f.assignment().id).not.toBe(first.id);
  expect(f.calls[1]!.prompt).toContain("Use the format specified in the approved design.");
  expect(f.read().increments[0]!.assignments[0]!.claim).toMatchObject({
    outcome: "decision_required",
  });
});

it("holds an unmerged closure and then records the corroborated merge without a ready handoff", async () => {
  const f = await fixture();
  await f.sweep();
  f.publish(1, 5, head);
  await f.sweep();
  f.pulls.get(5)!.state = "closed";
  await f.sweep();
  expect(f.read().attention?.reason).toContain("closed without merging");
  f.operate({ kind: "resume", reason: "Inspect updated GitHub state." });
  f.merge(5);
  await f.sweep();
  expect(f.read().increments[0]!.merge).toMatchObject({ headSha: head, mergeSha });
  expect(f.read().increments[1]!.assignments).toEqual([]);
});

it.each([false, true])(
  "advances a corroborated merge after restart with a committed contrary refresh: %s",
  async (committed) => {
    const f = await fixture();
    await f.sweep();
    f.publish(1, 5, head);
    await f.sweep();
    await f.sweep();
    await f.sweep();
    expect(f.store.findWorkflow(target.repository, 5)?.state).toBe("ready");
    f.failedChecks.add(head);
    if (committed) {
      const reconcile = createReconciler(f.store, f.github, () => ["quality"]);
      await reconcile({ ...target, pullRequest: 5 });
      expect(f.store.findWorkflow(target.repository, 5)?.state).toBe("awaiting_review");
    }
    f.merge(5);
    f.restart();
    await f.sweep();
    expect(f.read().increments[0]!.merge).toMatchObject({ headSha: head, mergeSha });
    expect(f.read().increments[1]!.assignments).toEqual([]);
  },
);

it("records a merge before workflow enrollment and defers completion while the plan is held", async () => {
  const f = await fixture();
  await f.sweep();
  f.publish(1, 5, head);
  const listing = vi.spyOn(f.github, "listOpenPullRequests").mockResolvedValueOnce([]);
  await f.sweep();
  listing.mockRestore();
  expect(f.store.findWorkflow(target.repository, 5)).toBeNull();
  f.operate({ kind: "stop", reason: "Deployment checkpoint." });
  f.merge(5);
  f.restart();
  await f.sweep();
  expect(f.read().increments[0]!.merge).toBeNull();
  expect(f.read().increments[1]!.assignments).toEqual([]);
  f.operate({ kind: "resume", reason: "Checkpoint verified." });
  await f.sweep();
  expect(f.read().increments[0]!.merge).toMatchObject({ headSha: head, mergeSha });
  expect(f.read().increments[1]!.assignments).toEqual([]);
  await f.sweep();
  expect(f.read().increments[1]!.assignments).toHaveLength(1);
});

it.each([
  { abandoned: true, restart: false },
  { abandoned: true, restart: true },
  { abandoned: false, restart: true },
])(
  "reconciles a merge with a superseded unknown review (abandoned: $abandoned, restart: $restart)",
  async ({ abandoned, restart }) => {
    const f = await fixture();
    await f.sweep();
    f.publish(1, 5, head);
    await f.sweep();
    f.deferReview();
    await f.sweep();

    const workflow = f.store.findWorkflow(target.repository, 5)!;
    const pr = f.store.prWorkflows();
    const [review] = pr.list(workflow.id);
    const executionId = review!.executionId;
    f.store.agentExecutions().recordRemote(executionId, {
      blockId,
      outcome: { outcome: "unknown", reason: "The executor exited without a result." },
    });
    if (abandoned) {
      pr.operate(workflow.id, { kind: "stop", reason: "Inspect the outstanding review." });
      pr.operate(workflow.id, {
        kind: "abandon",
        executionId,
        reason: "Accept the risk of late side effects from the original review.",
      });
      pr.operate(workflow.id, { kind: "resume", reason: "Allow a fresh review." });
    } else {
      pr.supersede({ workflow, version: pr.version(workflow.id) }, review!);
    }
    f.deferReview(false);
    await f.sweep();
    await f.sweep();

    expect(pr.list(workflow.id)).toMatchObject([
      { executionId, superseded: true, proof: null },
      { headSha: head, superseded: false, proof: expect.any(String) },
    ]);
    expect(f.store.findWorkflow(target.repository, 5)).toMatchObject({
      state: "ready",
      headSha: head,
      checks: [{ name: "quality", sha: head, outcome: "passed" }],
    });

    f.merge(5);
    if (restart) f.restart();
    await f.sweep();
    expect(f.store.findWorkflow(target.repository, 5)).toMatchObject({
      githubStatus: "merged",
      headSha: head,
    });
    expect(f.store.agentExecutions().get(executionId)?.status).toBe("unknown");
    if (abandoned) {
      expect(f.read().increments[0]!.merge).toMatchObject({ headSha: head, mergeSha });
      await f.sweep();
      expect(f.read().increments[1]!.assignments).toHaveLength(1);
    } else {
      expect(f.read().attention?.reason).toContain("unresolved Phase D execution");
      expect(f.read().increments[0]!.merge).toBeNull();
      expect(f.read().increments[1]!.assignments).toEqual([]);
    }
  },
);

it("records a merged lifecycle while held and recovers the original Phase D execution before advancing", async () => {
  const f = await fixture();
  await f.sweep();
  f.publish(1, 5, head);
  await f.sweep();
  f.deferReview();
  await f.sweep();
  const workflow = f.store.findWorkflow(target.repository, 5)!;
  const [review] = f.store.prWorkflows().list(workflow.id);
  expect(review).toBeDefined();
  f.operate({ kind: "stop", reason: "Checkpoint hold." });
  f.merge(5);
  f.restart();
  await f.sweep();
  expect(f.store.findWorkflow(target.repository, 5)?.githubStatus).toBe("merged");
  expect(f.read().increments[0]!.merge).toBeNull();
  f.operate({ kind: "resume", reason: "Checkpoint verified." });
  await f.sweep();
  expect(f.read().attention?.reason).toContain("unresolved Phase D execution");
  expect(f.read().increments[1]!.assignments).toEqual([]);
  const executionId = review!.executionId;
  const pr = f.store.prWorkflows();
  f.store.agentExecutions().recordRemote(executionId, {
    blockId,
    outcome: { outcome: "unknown", reason: "The executor exited without a result." },
  });
  f.setProcess("exited");
  f.reviews.set(5, [
    {
      id: 100,
      commit_id: head,
      state: "COMMENTED",
      user: { id: config.reviewer.producerId },
      body: "Review outcome: clean",
      submitted_at: new Date(Date.parse(review!.createdAt) + 1000).toISOString(),
    },
  ]);
  pr.operate(workflow.id, { kind: "stop", reason: "Prepare publication recovery." });
  pr.operate(workflow.id, {
    kind: "recover_outcome",
    executionId,
    publication: {
      headSha: head,
      reviewId: 100,
      outcome: "clean",
      findingIds: [],
      resolvedFindingIds: [],
    },
    attestQuiescent: false,
    reason: "The original Rex block exited.",
  });
  pr.operate(workflow.id, { kind: "resume", reason: "Corroborate the original review." });
  await f.sweep();
  expect(pr.list(workflow.id)[0]?.proof).toEqual(expect.any(String));
  expect(f.read().increments[0]!.merge).toBeNull();
  f.operate({ kind: "resume", reason: "Original execution resolved." });
  await f.sweep();
  expect(f.read().increments[0]!.merge).toMatchObject({ headSha: head, mergeSha });
  expect(f.read().increments[1]!.assignments).toEqual([]);
  expect(f.calls).toHaveLength(2);
});

it.each([false, true])(
  "persists the REST merge before a failed GraphQL read (plan: %s)",
  async (plan) => {
    const f = await fixture();
    await f.sweep();
    f.publish(1, 5, head);
    await f.sweep();
    const read = f.github.readPlanPullRequest;
    const spy = vi
      .spyOn(f.github, "readPlanPullRequest")
      .mockImplementation((pull, signal, scope, observeMerge) => {
        if ((scope === "repository") === plan) {
          f.merge(5);
          f.failMergeRead();
        }
        return read(pull, signal, scope, observeMerge);
      });
    expect(await (plan ? f.sweep() : f.reconcilePull(5))).toBe(false);
    spy.mockRestore();
    expect(f.store.findWorkflow(target.repository, 5)).toMatchObject({
      githubStatus: "merged",
      headSha: head,
    });
    expect(f.read().state).toBe("running");
    expect(f.read().increments[0]!.merge).toBeNull();
    expect(f.errors.join(" ")).toContain("Merge query unavailable.");
  },
);

it("drains a plan merge already in progress and defers the next increment until restart", async () => {
  const f = await fixture();
  await f.sweep();
  f.publish(1, 5, head);
  await f.sweep();
  await f.sweep();
  expect(f.store.findWorkflow(target.repository, 5)?.githubStatus).toBe("eligible");
  const read = f.github.readPlanPullRequest;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const spy = vi
    .spyOn(f.github, "readPlanPullRequest")
    .mockImplementation(async (pull, signal, scope, observeMerge) => {
      if (scope === "repository") {
        entered.resolve();
        await release.promise;
      }
      return read(pull, signal, scope, observeMerge);
    });
  const pass = f.sweep();
  await entered.promise;
  f.stopAdmission();
  f.merge(5);
  release.resolve();
  await pass;
  spy.mockRestore();
  expect(f.store.findWorkflow(target.repository, 5)?.githubStatus).toBe("merged");
  expect(f.read().increments[0]!.merge).toMatchObject({ headSha: head, mergeSha });
  expect(f.read().increments[1]!.assignments).toEqual([]);
  f.restart();
  await f.sweep();
  expect(f.read().increments[1]!.assignments).toHaveLength(1);
});

it("reconciles a resumed plan's merge after a closed start without assigning the next increment", async () => {
  const f = await fixture();
  await f.sweep();
  f.publish(1, 5, head);
  await f.sweep();
  await f.sweep();
  f.operate({ kind: "stop", reason: "Fixture hold" });
  f.merge(5);
  f.restart(true);
  await f.sweep();
  expect(f.store.findWorkflow(target.repository, 5)?.githubStatus).toBe("merged");
  expect(f.read().increments[0]!.merge).toBeNull();

  f.operate({ kind: "resume", reason: "Reconcile the observed merge" });
  const priorCalls = f.calls.length;
  expect(await f.sweep()).toBe(true);
  expect(f.read().increments[0]!.merge).toMatchObject({ headSha: head, mergeSha });
  expect(f.read().increments[1]!.assignments).toEqual([]);
  expect(f.calls).toHaveLength(priorCalls);

  f.restart();
  await f.sweep();
  expect(f.read().increments[1]!.assignments).toHaveLength(1);
});

it("keeps separate immutable approvals and preserves a stopped revision's history", async () => {
  const f = await fixture();
  const plans = f.store.plans();
  expect(plans.approve(f.approved).id).toBe(f.read().id);
  const next = {
    ...f.approved,
    revision: secondHead,
    increments: [{ number: 1, title: "Replacement", scope: "Changed scope." }],
  };
  expect(() => plans.approve(next)).toThrow("already has an active");
  await f.sweep();
  f.operate({ kind: "stop", reason: "Operator approved a replacement separately." });
  const replacement = plans.approve(next);
  expect(replacement.id).not.toBe(f.read().id);
  expect(() => f.operate({ kind: "resume", reason: "Check exclusivity." })).toThrow(
    "already has an active",
  );
  expect(f.read()).toMatchObject({ revision, state: "stopped" });
  expect(f.read().increments[0]!.scope).toBe("First scoped change.");
  expect(f.read().increments[0]!.assignments).toHaveLength(1);
});

it("adds plan tables to Phase D SQLite while preserving existing workflows", () => {
  const dir = mkdtempSync(join(tmpdir(), "switchyard-schema-"));
  const dbPath = join(dir, "schema.sqlite");
  try {
    const original = new WorkflowStore(dbPath);
    const id = `${target.repository}#1`;
    original.createWorkflow({
      id,
      identity: { repository: target.repository, pullRequest: 1 },
      headSha: head,
      state: "awaiting_review",
      requiredChecks: null,
      checks: [],
      escalationReason: null,
    });
    original.close();
    const raw = new DatabaseSync(dbPath);
    raw.exec(
      "DROP TABLE notification_outbox; ALTER TABLE workflows DROP COLUMN github_observed_at; ALTER TABLE workflows DROP COLUMN checks_observation; DROP TABLE plan_pull_requests; DROP TABLE plan_executions; ALTER TABLE agent_sessions DROP COLUMN reasoning_effort; PRAGMA user_version=22;",
    );
    raw.close();
    const upgraded = new WorkflowStore(dbPath);
    try {
      expect(upgraded.getWorkflow(id)?.headSha).toBe(head);
      expect(upgraded.plans().list()).toEqual([]);
    } finally {
      upgraded.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("records one PR event when plan inspection mirrors PR attention", async () => {
  const f = await fixture();
  await f.sweep();
  f.publish(1, 5, head);
  await f.sweep();
  const pr = f.store.prWorkflows();
  const workflow = f.store.findWorkflow(target.repository, 5)!;
  const attention = {
    reason: "Review execution needs intervention.",
    action: "Inspect the execution.",
    references: [],
  };
  pr.pause({ workflow, version: pr.version(workflow.id) }, attention);

  await f.reconcilePull(5);
  await f.reconcilePull(5);
  await f.sweep();
  const [event] = f.store.notifications().pending();
  expect(f.store.notifications().pending()).toHaveLength(1);
  expect(event).toMatchObject({
    kind: "pr_attention",
    payload: { ...attention, pullRequest: 5, planId: f.read().id, increment: 1, headSha: head },
  });
  expect(f.store.notifications().delivered(event!.id, 1, new Date().toISOString())).toBe(true);
  const out = vi.spyOn(console, "info").mockImplementation(() => {});
  await runPlanCommand(["plan", "attention"], f.dbPath, () => {
    throw new Error("Inspection should use the local database.");
  });
  expect(JSON.parse(String(out.mock.lastCall![0]))).toMatchObject([{ attention }]);
});

it("records the observed head for plan attention after an associated PR changes head", async () => {
  const f = await fixture();
  await f.sweep();
  f.publish(1, 5, head);
  await f.sweep();
  expect(f.read().increments[0]!.publication?.headSha).toBe(head);

  const pull = f.pulls.get(5)!;
  pull.headSha = secondHead;
  pull.state = "closed";
  await f.sweep();

  expect(f.store.notifications().pending()).toMatchObject([
    {
      kind: "plan_attention",
      payload: {
        pullRequest: 5,
        headSha: secondHead,
        reason: "The associated PR was closed without merging.",
      },
    },
  ]);
});

it("omits the head from plan attention when the associated PR cannot be read", async () => {
  const f = await fixture();
  await f.sweep();
  f.publish(1, 5, head);
  await f.sweep();
  expect(f.read().increments[0]!.publication?.headSha).toBe(head);
  const read = f.github.readPlanPullRequest;
  vi.spyOn(f.github, "readPlanPullRequest").mockImplementation(async (...args) => {
    if (args[2] === "repository") throw new GitHubResponseError(404, "/pulls/5");
    return read(...args);
  });

  await f.sweep();
  const attention = f.store
    .notifications()
    .pending()
    .find(({ kind }) => kind === "plan_attention");
  expect(attention?.payload).toMatchObject({
    pullRequest: 5,
    reason: "GitHub no longer returns the associated PR.",
  });
  expect(attention?.payload).not.toHaveProperty("headSha");
});

it("derives initial Implementer publication scope from the approved plan repository", async () => {
  const workflowConfig: PrWorkflowConfig = structuredClone(config);
  workflowConfig.implementer.agent.rex!.githubAuth = "installation";
  const f = await fixture(workflowConfig);
  await f.sweep();
  expect(f.calls).toHaveLength(1);
  expect(f.calls[0]?.publication).toEqual({
    target,
    role: "implementer",
    producerId: f.assignment().producerId,
  });
});

it.each([
  "created",
  "pushed",
  "missing",
  "actor",
  "ref",
  "sha",
  "ambiguous",
  "truncated",
  "denied",
])(
  "corroborates unsigned initial App publication using exact GitHub activity (%s)",
  async (activity) => {
    const workflowConfig: PrWorkflowConfig = structuredClone(config);
    workflowConfig.implementer.agent.rex!.githubAuth = "installation";
    workflowConfig.implementer.producerId = 360048809;
    const f = await fixture(workflowConfig);
    await f.sweep();
    f.publish(1, 5, head);
    f.unsignedCommits.add(head);
    // A later PR head still requires exact evidence for the originally reported SHA.
    f.pulls.get(5)!.headSha = secondHead;
    const ref = `refs/heads/${f.assignment().branch}`;
    const entry = {
      activity_type: activity === "pushed" ? "push" : "branch_creation",
      ref: activity === "ref" ? "refs/heads/other" : ref,
      after: activity === "sha" ? secondHead : head,
      actor: { id: activity === "actor" ? 999 : workflowConfig.implementer.producerId },
    };
    const data = activity === "missing" ? [] : [entry];
    if (activity === "ambiguous") data.push({ ...entry, actor: { id: 999 } });
    if (activity === "denied")
      f.github.readBranchActivity.mockRejectedValue(new GitHubResponseError(403, "/activity"));
    else f.github.readBranchActivity.mockResolvedValue({ data, hasNext: activity === "truncated" });

    await f.sweep();
    expect(f.github.readBranchActivity).toHaveBeenCalledWith(
      { ...target, pullRequest: 5 },
      ref,
      undefined,
      "repository",
    );
    if (activity === "created" || activity === "pushed") {
      expect(f.read().increments[0]!.publication?.headSha).toBe(head);
    } else {
      expect(f.read().increments[0]!.publication).toBeNull();
      expect(f.read().attention?.action).toContain("plan direction --associate");
      if (activity === "denied") expect(f.read().attention?.reason).toContain("HTTP 403");
      expect(f.calls).toHaveLength(1);
    }
  },
);

it("requires verified signatures for legacy initial publication", async () => {
  const f = await fixture();
  await f.sweep();
  expect(f.calls[0]?.prompt).toContain("Make signed commits");
  f.publish(1, 5, head);
  f.unsignedCommits.add(head);
  await f.sweep();
  expect(f.read().increments[0]!.publication).toBeNull();
  expect(f.github.readBranchActivity).not.toHaveBeenCalled();

  f.unsignedCommits.delete(head);
  f.operate({ kind: "resume", reason: "GitHub now reports a verified signature." });
  await f.sweep();
  expect(f.read().increments[0]!.publication?.headSha).toBe(head);
});
