import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { WorkflowStore } from "../src/store.ts";
import type { WorkflowCommand } from "../src/workflow.ts";

const repository = "owner/repo";
const head = "a".repeat(40);
const nextHead = "b".repeat(40);
const entry = {
  reason: "Operator decision required.",
  action: "Record direction.",
  references: [],
};

let directory: string;
let path: string;
let store: WorkflowStore;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "switchyard-notifications-"));
  path = join(directory, "switchyard.sqlite");
  store = new WorkflowStore(path);
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

function workflow(pullRequest: number) {
  const id = `${repository}#${pullRequest}`;
  store.createWorkflow({
    id,
    identity: { repository, pullRequest },
    state: "awaiting_review",
    headSha: head,
    githubStatus: "eligible",
    requiredChecks: [],
    checks: [],
    escalationReason: null,
  });
  return id;
}

function guard(id: string) {
  return { workflow: store.getWorkflow(id)!, version: store.prWorkflows().version(id) };
}

it("retires readiness only for a committed current observation and re-arms readiness by episode", () => {
  const id = workflow(1);
  const pr = store.prWorkflows();
  const original = guard(id);
  pr.setReady(original, true);
  const [first] = store.notifications().pending();
  expect(first).toMatchObject({ kind: "pr_ready", payload: { headSha: head } });
  pr.setReady(original, true);
  const losing = store.beginGitHubObservation(repository, 1);
  const winning = store.beginGitHubObservation(repository, 1);
  expect(
    losing.apply((writer) =>
      writer.transition(id, {
        type: "github_pull_request",
        status: "eligible",
        sha: nextHead,
      }),
    ),
  ).toBe(false);
  expect(store.notifications().pending()).toEqual([first]);

  using raw = new DatabaseSync(path);
  raw.exec(`CREATE TRIGGER fail_retirement BEFORE UPDATE ON notification_outbox
    BEGIN SELECT RAISE(ABORT, 'injected retirement failure'); END;`);
  const invalidate: WorkflowCommand = {
    type: "checks_received",
    configuredNames: ["ci"],
    evidence: [],
  };
  expect(() => winning.apply((writer) => writer.transition(id, invalidate))).toThrow(
    "injected retirement failure",
  );
  expect(store.getWorkflow(id)?.state).toBe("ready");
  expect(store.notifications().pending()).toEqual([first]);
  raw.exec("DROP TRIGGER fail_retirement");

  expect(winning.apply((writer) => writer.transition(id, invalidate))).toBe(true);
  expect(store.notifications().pending()).toEqual([]);
  expect(store.notifications().acknowledge(first!.id)).toBe(false);
  store.transition(id, { type: "checks_received", configuredNames: [], evidence: [] });
  pr.setReady(guard(id), true);
  const [second] = store.notifications().pending();
  expect(second?.id).not.toBe(first?.id);
  expect(second?.payload.headSha).toBe(head);
  expect(store.notifications().acknowledge(second!.id)).toBe(true);

  store.transition(id, { type: "github_pull_request", status: "eligible", sha: nextHead });
  pr.setReady(original, true);
  expect(store.notifications().pending()).toEqual([]);
  pr.setReady(guard(id), true);
  expect(store.notifications().pending()).toEqual([
    expect.objectContaining({
      kind: "pr_ready",
      payload: expect.objectContaining({ headSha: nextHead }),
    }),
  ]);
  expect(
    raw
      .prepare("SELECT delivered_at, retired_at FROM notification_outbox WHERE id=?")
      .get(second!.id),
  ).toMatchObject({ delivered_at: expect.any(String), retired_at: null });
});

it("starts an empty outbox on schema 24 and preserves existing readiness, holds and history", () => {
  const ready = workflow(1);
  const held = workflow(2);
  const cleared = workflow(3);
  const merged = workflow(4);
  store.prWorkflows().setReady(guard(ready), true);
  store.prWorkflows().pause(guard(held), entry);
  store
    .prWorkflows()
    .operate(held, { kind: "grant", reviews: 2, revisions: 1, reason: "Additional capacity." });
  store.prWorkflows().pause(guard(cleared), entry);
  store.prWorkflows().operate(cleared, { kind: "resume", reason: "Resolved." });
  store.prWorkflows().setReady(guard(merged), true);
  store.transition(merged, { type: "github_pull_request", status: "merged", sha: head });
  const plan = store.plans().approve({
    repository,
    path: "docs/plans/fixture.md",
    revision: head,
    blobSha: head,
    baseBranch: "main",
    increments: [{ number: 1, title: "Fixture", scope: "Upgrade history." }],
  });
  const completed = store.plans().update(plan, (next) => {
    next.state = "completed";
    next.increments[0]!.merge = {
      headSha: head,
      mergeSha: nextHead,
      mergedBy: 1,
      mergedAt: plan.approvedAt,
    };
  });
  const snapshot = store.listWorkflows();
  const histories = snapshot.map(({ id }) => store.transitions(id));
  store.close();
  {
    using raw = new DatabaseSync(path);
    raw.exec(
      "DROP TABLE notification_outbox; ALTER TABLE workflows DROP COLUMN readiness_suspended; PRAGMA user_version=24;",
    );
  }
  store = new WorkflowStore(path);
  expect(store.listWorkflows()).toEqual(snapshot);
  expect(snapshot.map(({ id }) => store.transitions(id))).toEqual(histories);
  expect(store.plans().get(plan.id)).toEqual(completed);
  expect(store.prWorkflows().attention(held)).toEqual(entry);
  expect(store.prWorkflows().allowances(held)).toMatchObject({
    reviews: { authorized: 5 },
    revisions: { authorized: 4 },
  });
  expect(store.prWorkflows().attention(cleared)).toBeNull();
  store.prWorkflows().setReady(guard(ready), true);
  store.prWorkflows().pause(guard(held), entry);
  expect(store.notifications().pending()).toEqual([]);
  store.prWorkflows().operate(held, { kind: "resume", reason: "Reassess." });
  store.prWorkflows().pause(guard(held), entry);
  expect(store.notifications().pending()).toEqual([
    expect.objectContaining({ kind: "pr_attention" }),
  ]);
});

it("leaves the current plan event intact on a failed or competing state write", () => {
  const plans = store.plans();
  const plan = plans.approve({
    repository,
    path: "docs/plans/fixture.md",
    revision: head,
    blobSha: head,
    baseBranch: "main",
    increments: [{ number: 1, title: "Fixture", scope: "Plan attention." }],
  });
  function pause(previous: typeof plan, attention = entry) {
    return plans.update(previous, (next) => {
      next.state = "attention";
      next.attention = attention;
    });
  }
  const held = pause(plan)!;
  const pending = store.notifications().pending();
  expect(pending).toHaveLength(1);
  using competing = new DatabaseSync(path);
  competing.exec(`CREATE TRIGGER fail_plan BEFORE UPDATE ON plan_executions
    BEGIN SELECT RAISE(ABORT, 'injected plan failure'); END;`);
  expect(() => plans.operate(plan.id, { kind: "resume", reason: "Resolved." })).toThrow(
    "injected plan failure",
  );
  competing.exec("DROP TRIGGER fail_plan");
  expect(pause(plan, { ...entry, reason: "Stale competing observation." })).toBeNull();
  expect(pause(held)).not.toBeNull();
  expect(store.notifications().pending()).toEqual(pending);
  pause(plans.get(plan.id)!, { ...entry, action: "Recover execution." });
  expect(store.notifications().acknowledge(pending[0]!.id)).toBe(false);
  expect(store.notifications().pending()).toEqual([
    expect.objectContaining({
      kind: "plan_attention",
      payload: expect.objectContaining({ action: "Recover execution." }),
    }),
  ]);
});

it("rolls back PR escalation and retains readiness when the attention write fails", () => {
  const id = workflow(1);
  const pr = store.prWorkflows();
  pr.setReady(guard(id), true);
  const pending = store.notifications().pending();
  const history = store.transitions(id);
  using raw = new DatabaseSync(path);
  raw.exec(`CREATE TRIGGER fail_attention BEFORE INSERT ON pr_attention
    BEGIN SELECT RAISE(ABORT, 'injected attention failure'); END;`);
  expect(() => pr.pause(guard(id), entry)).toThrow("injected attention failure");
  expect(pr.attention(id)).toBeNull();
  expect(store.transitions(id)).toEqual(history);
  expect(store.notifications().pending()).toEqual(pending);
  raw.exec("DROP TRIGGER fail_attention");
  pr.pause(guard(id), entry);
  expect(store.notifications().pending()).toEqual([
    expect.objectContaining({ kind: "pr_attention" }),
  ]);
  pr.operate(id, { kind: "stop", reason: "Pause deliberately." });
  expect(store.notifications().pending()).toEqual([]);
});
