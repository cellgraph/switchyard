import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { WorkflowStore } from "../src/store.ts";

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
      "DROP TABLE notification_outbox; DROP TABLE notification_sender; ALTER TABLE workflows DROP COLUMN github_observed_at; ALTER TABLE workflows DROP COLUMN checks_observed_at; PRAGMA user_version=24;",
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

it("preserves event history through rollback, competing observations, lifecycle changes and restart", () => {
  const id = workflow(1);
  const pr = store.prWorkflows();
  const original = guard(id);
  using raw = new DatabaseSync(path);
  const rows = () => raw.prepare("SELECT * FROM notification_outbox ORDER BY id").all();
  const losing = store.beginGitHubObservation(repository, 1);
  const winning = store.beginGitHubObservation(repository, 1);
  expect(losing.apply((writer) => writer.transition(id, { type: "readiness", ready: true }))).toBe(
    false,
  );
  expect(() =>
    winning.apply((writer) => {
      writer.transition(id, { type: "readiness", ready: true });
      throw new Error("Abort observation");
    }),
  ).toThrow("Abort observation");
  expect(rows()).toEqual([]);
  expect(store.getWorkflow(id)?.state).toBe("awaiting_review");

  pr.setReady(original, true);
  const [first] = store.notifications().pending();
  expect(first).toMatchObject({ kind: "pr_ready", payload: { headSha: head } });
  pr.setReady(original, true);
  pr.setReady(guard(id), false);
  pr.setReady(guard(id), true);
  const [, second] = store.notifications().pending();
  expect(second?.id).not.toBe(first?.id);
  expect(second?.payload.headSha).toBe(head);
  expect(store.notifications().delivered(second!.id, 1, new Date().toISOString())).toBe(true);
  expect(store.notifications().delivered(second!.id, 1, new Date().toISOString())).toBe(false);

  const history = rows();
  store.transition(id, { type: "github_pull_request", status: "draft", sha: nextHead });
  pr.setReady(original, true);
  store.transition(id, { type: "github_pull_request", status: "eligible", sha: nextHead });
  store.transition(id, { type: "checks_received", configuredNames: [], evidence: [] });
  pr.setReady(guard(id), true);
  store.transition(id, { type: "github_pull_request", status: "merged", sha: nextHead });
  expect(rows().slice(0, 2)).toEqual(history);
  const pending = store.notifications().pending();
  expect(pending.map(({ payload }) => payload.headSha)).toEqual([head, nextHead]);
  store.close();
  store = new WorkflowStore(path);
  expect(store.notifications().pending()).toEqual(pending);
});

it("keeps acknowledged attention visible until the workflow resolves it", () => {
  const id = workflow(1);
  const pr = store.prWorkflows();
  const current = guard(id);
  using raw = new DatabaseSync(path);
  raw.exec(`CREATE TRIGGER fail_event BEFORE INSERT ON notification_outbox
    BEGIN SELECT RAISE(ABORT, 'injected enqueue failure'); END;`);
  expect(() => pr.pause(current, entry)).toThrow("injected enqueue failure");
  expect(pr.attention(id)).toBeNull();
  expect(store.getWorkflow(id)?.state).toBe("awaiting_review");
  raw.exec("DROP TRIGGER fail_event");

  pr.pause(current, entry);
  pr.pause(current, entry);
  const [event] = store.notifications().pending();
  expect(event).toMatchObject({ kind: "pr_attention", payload: entry });
  expect(store.notifications().pending()).toHaveLength(1);
  expect(store.notifications().delivered(event!.id, 1, new Date().toISOString())).toBe(true);
  expect(pr.attention(id)).toEqual(entry);
  const committed = raw.prepare("SELECT * FROM notification_outbox WHERE id=?").get(event!.id);
  pr.operate(id, { kind: "resume", reason: "Resolved." });
  pr.operate(id, { kind: "stop", reason: "Deliberate pause." });
  expect(store.notifications().pending()).toEqual([]);
  expect(raw.prepare("SELECT * FROM notification_outbox WHERE id=?").get(event!.id)).toEqual(
    committed,
  );
});

it("deduplicates plan attention across guarded writes and rolls it back with the plan", () => {
  const plans = store.plans();
  const plan = plans.approve({
    repository,
    path: "docs/plans/fixture.md",
    revision: head,
    blobSha: head,
    baseBranch: "main",
    increments: [{ number: 1, title: "Fixture", scope: "Plan attention." }],
  });
  function pause(previous: typeof plan) {
    return plans.update(previous, (next) => {
      next.state = "attention";
      next.attention = entry;
    });
  }
  using raw = new DatabaseSync(path);
  raw.exec(`CREATE TRIGGER fail_event BEFORE INSERT ON notification_outbox
    BEGIN SELECT RAISE(ABORT, 'injected enqueue failure'); END;`);
  expect(() => pause(plan)).toThrow("injected enqueue failure");
  expect(plans.get(plan.id)).toEqual(plan);
  expect(store.notifications().pending()).toEqual([]);
  raw.exec("DROP TRIGGER fail_event");
  const held = pause(plan)!;
  const pending = store.notifications().pending();
  expect(pending).toHaveLength(1);
  expect(pause(plan)).toBeNull();
  expect(pause(held)).not.toBeNull();
  plans.operate(plan.id, { kind: "stop", reason: "Deliberate pause." });
  plans.operate(plan.id, { kind: "resume", reason: "Resolved." });
  expect(store.notifications().pending()).toEqual(pending);
});

it("preserves schema 25 pending events and legacy receipts without synthesizing a message ID", () => {
  const id = workflow(1);
  store.prWorkflows().setReady(guard(id), true);
  store.prWorkflows().pause(guard(id), entry);
  const [ready, attention] = store.notifications().pending();
  const receipt = "2026-11-30T00:00:00.000Z";
  expect(store.notifications().delivered(ready!.id, 7, receipt)).toBe(true);
  store.close();
  {
    using raw = new DatabaseSync(path);
    raw.exec(`
      DROP INDEX pending_notifications;
      ALTER TABLE notification_outbox RENAME TO fixture_outbox;
      CREATE TABLE notification_outbox (
        id INTEGER PRIMARY KEY, kind TEXT NOT NULL, source_id TEXT NOT NULL,
        episode INTEGER NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL,
        delivered_at TEXT, UNIQUE(kind, source_id, episode)
      );
      CREATE INDEX pending_notifications ON notification_outbox(id) WHERE delivered_at IS NULL;
      INSERT INTO notification_outbox
        SELECT id, kind, source_id, episode, payload, created_at, delivered_at FROM fixture_outbox;
      DROP TABLE fixture_outbox;
      DROP TABLE notification_sender;
      ALTER TABLE workflows DROP COLUMN github_observed_at;
      ALTER TABLE workflows DROP COLUMN checks_observed_at;
      PRAGMA user_version=25;
    `);
  }
  store = new WorkflowStore(path);
  expect(store.notifications().pending()).toEqual([attention]);
  expect(store.notifications().deliveryStatus().lastDelivery).toEqual({
    id: ready!.id,
    deliveredAt: receipt,
    messageId: null,
  });
  expect(store.notifications().requeue(ready!.id)).toBe(false);
  expect(store.prWorkflows().attention(id)).toEqual(entry);
});
