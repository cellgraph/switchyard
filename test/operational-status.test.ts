import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { controllerHealth } from "../src/operational-health.ts";
import { operationalStatus } from "../src/status.ts";
import { WorkflowStore } from "../src/store.ts";
import { deliverNext, telegramSender } from "../src/telegram.ts";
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
        githubFreshness: "current",
        ci: {
          headSha: fixture.headSha,
          freshness: "missing",
          requiredChecks: [
            { name: "Quality checks", outcome: "missing" },
            { name: "Release smoke test", outcome: "missing" },
          ],
        },
        attention: fixture.attention,
        assignments: [{ executions: [{ id: fixture.executionId, status: "unknown" }] }],
      },
    ],
    reconciliation: { state: "missing" },
    outbox: { senderFreshness: "missing" },
  });
  const text = cli("status");
  expect(text.status).toBe(0);
  for (const evidence of [
    fixture.headSha,
    fixture.executionId,
    fixture.attention.reason,
    fixture.attention.action,
    "Quality checks: missing",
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

it("reports stale or absent head observations separately from a recorded passing check", () => {
  const fixture = makeStatusFixture(path);
  const store = new WorkflowStore(path);
  try {
    store.prWorkflows().operate(fixture.workflowId, { kind: "resume", reason: "Fixture recovery" });
    store.transition(fixture.workflowId, {
      type: "checks_received",
      configuredNames: ["Quality checks", "Release smoke test"],
      evidence: [{ name: "Quality checks", sha: fixture.headSha, outcome: "passed" }],
    });
    expect(operationalStatus(store, Date.now() + 120_001).workflows[0]?.ci).toMatchObject({
      freshness: "stale",
      requiredChecks: [{ outcome: "passed" }, { outcome: "missing" }],
    });
    const newHead = "b".repeat(40);
    store.transition(fixture.workflowId, {
      type: "github_pull_request",
      sha: newHead,
      status: "eligible",
    });
    expect(operationalStatus(store).workflows[0]?.ci).toMatchObject({
      headSha: newHead,
      freshness: "missing",
      requiredChecks: [{ outcome: "missing" }, { outcome: "missing" }],
    });
  } finally {
    store.close();
  }
});

it("tracks continuing health across partial progress, restart, stale periods, recovery and recurrence", async () => {
  const store = new WorkflowStore(path);
  const start = Date.parse("2026-11-30T00:00:00Z");
  const at = (elapsed: number) => new Date(start + elapsed).toISOString();
  const tick = (elapsed: number) => store.recordSenderProgress(start + elapsed);
  const healthEvents = () =>
    store
      .notifications()
      .pending()
      .filter(({ kind }) => kind === "controller_health");
  try {
    let { id } = store.claimWorker([], 60_000, at(0))!.record;
    store.updateWorker(id, {
      fullSweepUnavailableSince: at(0),
      lastFullSweepAt: at(10),
      lastFullSweepSucceeded: false,
    });
    tick(179_999);
    expect(healthEvents()).toEqual([]);
    store.updateWorker(id, { lastPassFinishedAt: at(170_000), lastPassSucceeded: true });
    tick(180_000);
    tick(181_000);
    expect(healthEvents()).toHaveLength(1);
    expect(controllerHealth(store.workerRecord(), start + 181_000).state).toBe("unavailable");
    store.updateWorker(id, { stoppingAt: at(182_000), stoppedAt: at(183_000) });
    tick(200_000);
    expect(healthEvents()).toHaveLength(1);
    ({ id } = store.claimWorker([], 60_000, at(210_000))!.record);
    expect(store.workerRecord()?.fullSweepUnavailableSince).toBe(at(0));
    store.updateWorker(id, { lastPassFinishedAt: at(211_000), lastPassSucceeded: true });
    tick(212_000);
    expect(healthEvents()).toHaveLength(1);
    tick(391_000);
    tick(392_000);
    expect(healthEvents()).toHaveLength(2);
    expect(controllerHealth(store.workerRecord(), start + 392_000).state).toBe("stale");

    store.updateWorker(id, {
      lastFullSweepAt: at(400_000),
      lastSuccessfulFullSweepAt: at(400_000),
      lastFullSweepSucceeded: true,
      lastPassFinishedAt: at(400_000),
      fullSweepUnavailableSince: null,
    });
    tick(400_000);
    expect(controllerHealth(store.workerRecord(), start + 400_000).state).toBe("current");
    const send = vi.fn(async () => ({ messageId: 10 }));
    expect(await deliverNext(store.notifications(), send, () => start + 400_000)).toBe(true);
    expect(send.mock.calls).toHaveLength(1);
    expect(healthEvents()).toHaveLength(1);

    store.updateWorker(id, {
      fullSweepUnavailableSince: at(460_000),
      lastPassFinishedAt: at(630_000),
    });
    tick(640_000);
    expect(healthEvents()).toHaveLength(2);
    tick(810_000);
    expect(healthEvents()).toHaveLength(3);
  } finally {
    store.close();
  }
});

it("keeps credential-bearing transport errors out of status and sender diagnostics", async () => {
  makeStatusFixture(path);
  chmodSync(path, 0o600);
  const store = new WorkflowStore(path);
  const token = "123:synthetic-private-token";
  try {
    await deliverNext(
      store.notifications(),
      telegramSender(token, "123", async () => {
        throw new Error(`https://api.telegram.org/bot${token}/sendMessage`);
      }),
    );
  } finally {
    store.close();
  }
  const result = cli("status", "--json");
  expect(result.stdout).toContain('"failure": "transport"');
  expect(result.stdout).not.toContain(token);
  const invalidSender = spawnSync(process.execPath, ["src/sender.ts"], {
    env: { SWITCHYARD_DB_PATH: path, TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: "invalid chat" },
    encoding: "utf8",
  });
  expect(invalidSender.status).toBe(1);
  expect(invalidSender.stderr).toContain("configuration");
  expect(invalidSender.stderr).not.toContain(token);
});
