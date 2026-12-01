import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { loadNamedAgent } from "../src/agent-config.ts";
import { loadConfig } from "../src/config.ts";
import { workerStatus } from "../src/controller.ts";
import { createReconciler } from "../src/reconcile.ts";
import { WorkflowStore } from "../src/store.ts";
import { prRoles } from "../src/pr-assignments.ts";
import { headA, openPull } from "./fixtures/github.ts";

const primary = "owner/fixture";
const repositories = [primary, "owner/plan-reserved", "owner/plan-retry"].map((repository, i) => ({
  repository,
  installationId: i + 1,
}));
const cleanups: (() => void)[] = [];
afterEach(() =>
  cleanups
    .splice(0)
    .reverse()
    .forEach((cleanup) => cleanup()),
);

it.each([
  { closed: true, onceOnly: false, provider: "claude-code" },
  { closed: true, onceOnly: true, provider: "codex" },
  { closed: false, onceOnly: true, provider: "claude-code" },
] as const)(
  "starts the real controller with %j",
  async ({ closed, onceOnly, provider }) => {
    const root = mkdtempSync(join(tmpdir(), "switchyard-admission-"));
    const dbPath = join(root, "state.sqlite");
    const store = new WorkflowStore(dbPath);
    cleanups.push(() => {
      store.close();
      rmSync(root, { recursive: true, force: true });
    });
    const configPath = join(root, "controller.json");
    const agentsPath = join(root, "agents.json");
    const rexPath = join(root, "rex");
    const rexLog = join(root, "rex.log");
    const evidencePath = join(root, "evidence.json");
    const keyPath = join(root, "app.pem");
    const githubPath = join(root, "github.mjs");
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    writeFileSync(keyPath, privateKey.export({ format: "pem", type: "pkcs8" }));
    writeFileSync(rexLog, "");
    writeFileSync(
      rexPath,
      `#!${process.execPath}
const { appendFileSync, copyFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(rexLog)}, JSON.stringify(args) + "\\n");
const command = args[3];
if (command === "block") console.log(JSON.stringify({last_exit: {exit_code: 0}}));
else if (command === "cp" && args[4].endsWith("/evidence.json") && args[2].includes("old-agent"))
  copyFileSync(${JSON.stringify(evidencePath)}, args[5]);
else if (command === "run") console.log(JSON.stringify({block_ids: []}));
else if (command !== "cp" || args[4] !== "-s") process.exitCode = 1;
`,
      { mode: 0o700 },
    );

    const agents = Object.fromEntries(
      (["codex", "claude-code"] as const).flatMap((native) =>
        prRoles.map(
          (role) =>
            [
              `${native}-${role}`,
              {
                provider: native,
                placement: "rex",
                workingDirectory: "/fixture",
                configDirectory: `/profiles/${native}-${role}`,
                rex: {
                  endpoint: `ssh://fixture@${native}.test/run/rex.sock`,
                  executable: rexPath,
                  executor: `/fixture/${native}/executor.ts`,
                  node: "/opt/node",
                  stateDirectory: "/attempts",
                  session: "session:11111111-1111-1111-1111-111111111111",
                },
              } as const,
            ] as const,
        ),
      ),
    );
    const roles = Object.fromEntries(
      prRoles.map((role, i) => [role, { agent: `${provider}-${role}`, githubUserId: 101 + i }]),
    );
    writeFileSync(agentsPath, JSON.stringify({ agents }));
    writeFileSync(
      configPath,
      JSON.stringify({
        repositories,
        agentsFile: "agents.json",
        requiredChecks: Object.fromEntries(
          repositories.map(({ repository }) => [repository, ["CI"]]),
        ),
        prWorkflows: Object.fromEntries(
          repositories.map(({ repository }) => [repository, { ...roles, checkApps: { CI: 500 } }]),
        ),
      }),
    );
    const config = loadConfig(configPath);
    for (const [name, { placement, rex, ...context }] of Object.entries(agents)) {
      expect(placement).toBe("rex");
      expect(loadNamedAgent(agentsPath, name)).toEqual({ agentName: name, context, rex });
    }
    const workflowConfig = config.workflows.get(primary)!;
    for (const [i, role] of prRoles.entries())
      expect(workflowConfig[role]).toEqual({
        agent: loadNamedAgent(agentsPath, `${provider}-${role}`),
        producerId: 101 + i,
      });
    expect(config.checkApps.get(primary)?.get("CI")).toBe(500);

    const reconcile = createReconciler(
      store,
      {
        readPullRequest: async () => openPull(primary),
        readChecks: async () => [{ sha: headA, name: "CI", outcome: "passed" }],
        completeReconciliation() {},
      },
      () => ["CI"],
    );
    // Inventory sees PRs 1–5. PR 6 becomes eligible before the controller starts.
    for (const pullRequest of [1, 2, 3, 4, 5])
      await reconcile({ ...repositories[0]!, pullRequest });
    const pr = store.prWorkflows();
    expect(store.findWorkflow(primary, 6)).toBeNull();
    pr.operate(`${primary}#1`, { kind: "stop", reason: "Fixture hold" });
    pr.operate(`${primary}#1`, { kind: "resume", reason: "Fixture resume" });
    const executions = store.agentExecutions();
    const reviewer = workflowConfig.reviewer;
    const reserved = [2, 3, 4].map((number) => {
      const workflow = store.findWorkflow(primary, number)!;
      return pr.reserve(
        { workflow, version: pr.version(workflow.id) },
        { role: "reviewer", previousFindingIds: [] },
        reviewer.agent.agentName,
        reviewer.producerId,
      )!;
    });
    function claim(id: string, assignmentId: string, agent: typeof reviewer.agent) {
      return executions.claim({ id, assignmentId, ...agent }).execution;
    }
    const retry = claim(reserved[1]!.executionId, reserved[1]!.id, reviewer.agent);
    executions.recordRemote(retry.id, {
      outcome: { outcome: "not_started", reason: "Fixture retry" },
    });
    const oldRex = {
      ...reviewer.agent.rex!,
      endpoint: "ssh://fixture@old-agent.test/run/rex.sock",
      session: "session:22222222-2222-2222-2222-222222222222",
      stateDirectory: "/old-attempts",
    };
    const recovered = claim(reserved[2]!.executionId, reserved[2]!.id, {
      ...reviewer.agent,
      rex: oldRex,
    });
    expect(executions.authorizeRemoteDispatch(recovered.id)).toBe(true);
    const blockId = "block:33333333-3333-3333-3333-333333333333";
    writeFileSync(
      evidencePath,
      JSON.stringify({
        version: 1,
        key: recovered.remote!.key,
        executionId: recovered.id,
        assignmentId: recovered.assignmentId,
        sessionId: recovered.sessionId,
        expectedNativeId: null,
        nativeId: null,
        blockId,
        result: { outcome: "not_started", reason: "Fixture recovered nonexecution" },
      }),
    );
    const plans = store.plans();
    for (const [i, { repository }] of repositories.entries()) {
      const plan = plans.approve({
        repository,
        path: "docs/plans/fixture.md",
        revision: headA,
        blobSha: headA,
        baseBranch: "main",
        increments: [{ number: 1, title: "Fixture increment", scope: "Fixture scope" }],
      });
      if (i === 0) {
        plans.operate(plan.id, { kind: "stop", reason: "Fixture hold" });
        plans.operate(plan.id, { kind: "resume", reason: "Fixture resume" });
        continue;
      }
      const implementer = config.workflows.get(repository)!.implementer;
      const id = `plan-assignment-${i}`;
      const executionId = `plan-execution-${i}`;
      plans.update(plan, (next) => {
        next.increments[0]!.assignments.push({
          id,
          branch: `feat/${id}`,
          agentName: implementer.agent.agentName,
          producerId: implementer.producerId,
          executionIds: [executionId],
          claim: null,
          direction: null,
          createdAt: plan.approvedAt,
        });
      });
      if (i === 2) {
        claim(executionId, id, implementer.agent);
        executions.recordRemote(executionId, {
          outcome: { outcome: "not_started", reason: "Fixture retry" },
        });
      }
    }
    // Make both stored retry attempts eligible before startup.
    const db = new DatabaseSync(dbPath);
    db.prepare("UPDATE agent_executions SET finished_at=?").run(new Date(0).toISOString());
    const beforePlans = plans.list();
    const beforeExecutions = db
      .prepare("SELECT id, remote_launch_authorized FROM agent_executions ORDER BY id")
      .all();
    db.close();

    writeFileSync(
      githubPath,
      `
    globalThis.fetch = async (url, options) => {
      const path = url.pathname;
      if (path.endsWith("/access_tokens"))
        return Response.json({token:"fixture", expires_at:"2099-01-01T00:00:00Z"});
      if (options?.method && options.method !== "GET") throw new Error("Unexpected write");
      const head = ${JSON.stringify(headA)};
      const repository = path.split("/").slice(2, 4).join("/");
      if (path.endsWith("/pulls"))
        return Response.json(repository === ${JSON.stringify(primary)} && !url.searchParams.has("head")
          ? [1, 2, 3, 4, 6].map(number => ({number})) : []);
      const number = Number(path.split("/").at(-1));
      if (number && path.includes("/pulls/")) return Response.json({
        number, draft: false, merged: false, state: number === 5 ? "closed" : "open",
        head: {sha: head, ref: "feat/pr-" + number, repo: {full_name: repository}},
        base: {ref: "main", repo: {full_name: repository}}, user: {id: 200},
        created_at: "2026-01-01T00:00:00Z",
      });
      if (path.endsWith("/check-runs")) return Response.json({check_runs: [
        {name:"CI", app:{id:500}, head_sha:head, status:"completed", conclusion:"success"},
        {name:"CI", app:{id:501}, head_sha:head, status:"completed", conclusion:"failure"},
      ]});
      if (path.endsWith("/status")) return Response.json({sha:head, statuses: []});
      if (path.endsWith("/reviews") || path.endsWith("/comments")) return Response.json([]);
      throw new Error("Unexpected read " + path);
    };
    `,
    );
    const child = spawn(
      process.execPath,
      [
        "--import",
        githubPath,
        "src/main.ts",
        ...(closed ? ["--closed-admission"] : []),
        ...(onceOnly ? ["--once"] : []),
        configPath,
      ],
      {
        env: {
          ...process.env,
          GITHUB_WEBHOOK_SECRET: "",
          GITHUB_APP_CLIENT_ID: "fixture",
          GITHUB_APP_PRIVATE_KEY_PATH: keyPath,
          SWITCHYARD_DB_PATH: dbPath,
          SWITCHYARD_TELEGRAM_ENABLED: "0",
        },
      },
    );
    cleanups.push(() => {
      child.kill("SIGKILL");
    });
    const exited = once(child, "close");
    let errors = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      errors += chunk;
    });
    const events = [];
    for await (const line of createInterface({ input: child.stdout })) {
      const event = JSON.parse(line);
      events.push(event);
      if (!onceOnly && event.event === "reconciliation_finished") child.kill("SIGTERM");
    }
    expect(await exited, errors).toEqual([0, null]);
    expect(events[0]).toEqual({ event: "controller_admission", open: !closed });
    expect(events).toContainEqual(
      expect.objectContaining({ event: "reconciliation_finished", succeeded: true }),
    );
    expect(workerStatus(store)).toMatchObject({ state: "stopped" });
    expect(store.findWorkflow(primary, 6)).toMatchObject({
      githubStatus: "eligible",
      headSha: headA,
      checks: [{ name: "CI", outcome: "passed" }],
    });
    expect(store.findWorkflow(primary, 5)?.githubStatus).toBe("closed");
    expect(executions.get(recovered.id)).toMatchObject({
      status: "not_started",
      remote: { launchAuthorized: true, blockId, resultDigest: expect.any(String) },
    });
    const calls: string[][] = readFileSync(rexLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(calls).toContainEqual([
      "--autostart=false",
      "-S",
      oldRex.endpoint,
      "block",
      "call",
      "-s",
      oldRex.session,
      "-b",
      blockId,
      "process",
      "{}",
    ]);
    expect(
      calls.some(
        (args) =>
          args[2] === oldRex.endpoint &&
          args[4] === `:${oldRex.stateDirectory}/${recovered.remote!.key}/evidence.json`,
      ),
    ).toBe(true);
    if (closed) {
      expect(calls.every((args) => args[2] === oldRex.endpoint)).toBe(true);
      expect(plans.list()).toEqual(beforePlans);
      for (const number of [1, 2, 3, 4, 5, 6]) {
        const assignment = reserved.find(({ workflowId }) => workflowId === `${primary}#${number}`);
        expect(pr.list(`${primary}#${number}`)).toEqual(assignment ? [assignment] : []);
      }
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        expect(
          db.prepare("SELECT id, remote_launch_authorized FROM agent_executions ORDER BY id").all(),
        ).toEqual(beforeExecutions);
      } finally {
        db.close();
      }
    } else {
      expect(
        calls.some((args) => args[3] === "run" && args[2] === reviewer.agent.rex!.endpoint),
      ).toBe(true);
      const firstAssignment = pr.list(`${primary}#1`)[0]!;
      expect(executions.get(firstAssignment.executionId)?.remote?.launchAuthorized).toBe(true);
    }
  },
  15_000,
);
