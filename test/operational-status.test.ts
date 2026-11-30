import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { currentIncrement } from "../src/plan-store.ts";
import { operationalStatus } from "../src/status.ts";
import { WorkflowStore } from "../src/store.ts";
import { makeStatusFixture } from "./fixtures/operational-status.ts";

let directory: string;
let path: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "switchyard-status-"));
  path = join(directory, "db.sqlite");
});
afterEach(() => {
  chmodSync(directory, 0o700);
  rmSync(directory, { recursive: true, force: true });
});

function cli(...args: string[]) {
  return spawnSync(process.execPath, ["src/main.ts", ...args], {
    env: { SWITCHYARD_DB_PATH: path },
    encoding: "utf8",
  });
}

it("offers all help with a missing database and never creates it during inspection", () => {
  for (const args of [[], ["plan"], ["workflow"], ["agent"]]) {
    const result = cli(...args, "--help");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("docs/cli.md");
    expect(result.stdout).toContain("Read-only");
  }
  const guide = cli("--guide");
  expect(guide.status, guide.stderr).toBe(0);
  expect(guide.stdout).toBe(readFileSync("docs/cli.md", "utf8"));
  const result = cli("status", "--json");
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(readdirSync(directory)).toEqual([]);
});

it("reports the same exact-head checks and attention in text and JSON from a read-only fixture", () => {
  const fixture = makeStatusFixture(path);
  const before = readFileSync(path);
  chmodSync(path, 0o444);
  chmodSync(directory, 0o555);
  const result = cli("status", "--json");
  expect(result.status, result.stderr).toBe(0);
  const status = JSON.parse(result.stdout);
  expect(status).toMatchObject({
    plans: [
      {
        id: fixture.id,
        revision: fixture.revision,
        increment: 2,
        completedIncrements: 1,
        attention: fixture.attention,
      },
    ],
    workflows: [
      {
        headSha: fixture.headSha,
        githubObservedAt: expect.any(String),
        review: null,
        allowances: { reviews: { reservedOrUsed: 1, authorized: 3 } },
        ci: {
          headSha: fixture.headSha,
          observedAt: expect.any(String),
          state: "observed",
          requiredChecks: [
            { name: "Quality checks", outcome: "passed" },
            { name: "Release smoke test", outcome: "missing" },
          ],
        },
        attention: fixture.attention,
        assignments: [
          {
            role: "reviewer",
            executions: [
              {
                id: fixture.executionId,
                status: "unknown",
                startedAt: expect.any(String),
                reason: "Connection lost during publication.",
                sessionId: expect.any(String),
              },
            ],
          },
        ],
      },
    ],
    reconciliation: { startedAt: null, lastCompletedAt: null, lastOutcome: null },
    outbox: { failed: 0, latestError: null },
  });
  const text = cli("status");
  expect(text.status).toBe(0);
  for (const evidence of [
    fixture.headSha,
    fixture.executionId,
    fixture.attention.reason,
    fixture.attention.action,
    "Quality checks: passed",
    "Exact-head review evidence missing",
    "reviews 1/3",
    "Connection lost during publication.",
    "(reviewer)",
    "Release smoke test: missing",
  ])
    expect(text.stdout).toContain(evidence);
  for (const args of [
    ["plan", "list"],
    ["plan", "attention"],
    ["plan", "inspect", fixture.id],
    ["workflow", "list"],
    ["workflow", "attention"],
    ["workflow", "inspect", fixture.workflowId],
    ["agent", "status", fixture.executionId],
  ]) {
    const inspected = cli(...args);
    expect(inspected.status, inspected.stderr).toBe(0);
    expect(() => JSON.parse(inspected.stdout)).not.toThrow();
  }
  expect(readFileSync(path)).toEqual(before);
  expect(readdirSync(directory)).toEqual(["db.sqlite"]);
});

it("includes committed live WAL observations and invalidates evidence when the head changes", () => {
  const fixture = makeStatusFixture(path);
  const store = new WorkflowStore(path);
  try {
    const role = store.prWorkflows().list(fixture.workflowId)[0]!;
    // A verified review is recorded only after publication corroboration.
    store.prWorkflows().operate(fixture.workflowId, { kind: "resume", reason: "Fixture recovery" });
    const workflow = store.getWorkflow(fixture.workflowId)!;
    const pr = store.prWorkflows();
    const guard = { workflow, version: pr.version(workflow.id) };
    expect(
      pr.corroborate(guard, role, "fixture-proof", (reviews) => {
        reviews.record({
          id: role.id,
          workflowId: workflow.id,
          headSha: fixture.headSha,
          githubReviewId: 71,
          outcome: "clean",
          completedAt: "2026-11-30T00:00:00Z",
          findingCommentIds: [],
        });
      }),
    ).toBe(true);
    expect(operationalStatus(store).workflows[0]?.review).toMatchObject({
      headSha: fixture.headSha,
      outcome: "clean",
      githubReviewId: 71,
    });
    const newHead = "b".repeat(40);
    store.transition(fixture.workflowId, {
      type: "github_pull_request",
      sha: newHead,
      status: "eligible",
    });
    const result = cli("status", "--json");
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).workflows[0]).toMatchObject({
      headSha: newHead,
      review: null,
      ci: {
        headSha: newHead,
        observedAt: null,
        state: "unrecorded",
        requiredChecks: [{ outcome: "missing" }, { outcome: "missing" }],
      },
    });
  } finally {
    store.close();
  }
});

it("reports confirmed launch failures for current assignments before attention is required", () => {
  const fixture = makeStatusFixture(path, "not_started");
  const result = cli("status", "--json");
  expect(result.status, result.stderr).toBe(0);
  const workflow = JSON.parse(result.stdout).workflows[0];
  expect(workflow.attention).toBeNull();
  const execution = workflow.assignments[0].executions[0];
  expect(execution).toMatchObject({
    id: fixture.executionId,
    status: "not_started",
    claimedAt: expect.any(String),
    startedAt: null,
    finishedAt: expect.any(String),
    reason: "Launch refused.",
  });
  const readable = cli("status");
  expect(readable.status, readable.stderr).toBe(0);
  expect(readable.stdout).toContain(
    `(not_started), claimed ${execution.claimedAt}, outcome recorded ${execution.finishedAt}`,
  );
  expect(readable.stdout).toContain("Launch refused.");
});

it("reports the latest confirmed launch failure for the plan assignment requiring attention", () => {
  const fixture = makeStatusFixture(path);
  const store = new WorkflowStore(path);
  try {
    const plans = store.plans();
    const plan = plans.get(fixture.id)!;
    const assignmentId = "plan-assignment";
    const executionIds = ["first-attempt", "second-attempt", "third-attempt"];
    plans.update(plan, (next) => {
      currentIncrement(next)!.assignments.push({
        id: assignmentId,
        branch: "feat/fixture",
        agentName: "fixture-implementer",
        producerId: 1,
        createdAt: plan.approvedAt,
        executionIds,
        direction: null,
        claim: null,
      });
      next.state = "attention";
      next.attention = {
        reason: "Three attempts confirmed that the assignment did not start.",
        action: "Resolve the launch problem and explicitly authorize another assignment.",
        references: ["execution:third-attempt"],
      };
    });
    const agents = store.agentExecutions();
    for (const id of executionIds) {
      agents.claim({
        id,
        assignmentId,
        context: { provider: "codex", workingDirectory: "/fixture" },
      });
      agents.finish(id, { outcome: "not_started", reason: "Launch refused." }, null);
    }

    const execution = agents.get("third-attempt")!;
    expect(operationalStatus(store).plans[0]?.assignments).toMatchObject([
      {
        id: assignmentId,
        role: "implementer",
        executions: [
          {
            id: execution.id,
            status: "not_started",
            claimedAt: execution.claimedAt,
            startedAt: null,
            finishedAt: execution.finishedAt,
            reason: execution.reason,
          },
        ],
      },
    ]);
  } finally {
    store.close();
  }
});
