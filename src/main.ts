import { once } from "node:events";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createAgentController } from "./agent-controller.ts";
import { runAgentCommand } from "./agent-command.ts";
import {
  createController,
  createGitHubRetryOwnerCheck,
  describeError,
  runController,
  workerStatus,
} from "./controller.ts";
import { loadConfig } from "./config.ts";
import { createGitHubReader } from "./github-api.ts";
import {
  createGitHubAppClient,
  resumeGitHubAfterSecondaryLimit,
  type GitHubRepository,
} from "./github-app.ts";
import { positiveInteger } from "./github-data.ts";
import { runPlanCommand } from "./plan-command.ts";
import { createPlanCoordinator, planBlockingExecutions } from "./plan-execution.ts";
import { canReadPullRequestChecks, createReconciler } from "./reconcile.ts";
import { runPrCommand } from "./pr-command.ts";
import { createPrCoordinator } from "./pr-workflow.ts";
import { createRexExecution } from "./rex-execution.ts";
import { operationalStatus, statusText } from "./status.ts";
import { telegramFromEnvironment } from "./telegram.ts";
import { WorkflowStore } from "./store.ts";
import { createWebhookServer } from "./webhook.ts";

function makeAppClient(
  store: WorkflowStore,
  repositories: GitHubRepository[],
  checkApps: ReadonlyMap<string, ReadonlyMap<string, number>>,
) {
  const clientId = process.env.GITHUB_APP_CLIENT_ID;
  const keyPath = process.env.GITHUB_APP_PRIVATE_KEY_PATH;
  if (!clientId || !keyPath)
    throw new Error("Set GITHUB_APP_CLIENT_ID and GITHUB_APP_PRIVATE_KEY_PATH.");
  return createGitHubAppClient({
    clientId,
    workflowEvidence: (target) => checkApps.has(target.repository),
    privateKey: readFileSync(keyPath, "utf8"),
    rateLimits: store.githubRateLimits(),
    retryDeadlines: store.reconciliationRetries(),
    isRetryOwnerActive: createGitHubRetryOwnerCheck(store, repositories),
    canReadPullRequestChecks: (target, pullRequest) =>
      canReadPullRequestChecks(store, target.repository, pullRequest),
  });
}

function makeReader(
  store: WorkflowStore,
  repositories: GitHubRepository[],
  checkApps: ReadonlyMap<string, ReadonlyMap<string, number>>,
) {
  return createGitHubReader(makeAppClient(store, repositories, checkApps), checkApps);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dbPath = process.env.SWITCHYARD_DB_PATH ?? "switchyard.sqlite";
  process.umask(0o077);
  if (args[0] === "--help" || args[0] === "-h") {
    console.info(`Usage: switchyard COMMAND (from a checkout, npm start -- COMMAND)
  status [--json]                        Read-only, text by default
  --guide                                Read-only, operating guide in Markdown
  plan --help                            Approved plans and operator actions
  workflow --help                        PR workflows and operator actions
  agent --help                           Native executions and recovery
  --worker-status                        Read-only, JSON
  --review-status WORKFLOW_ID            Read-only, JSON
  --resume-github                        Changes state, clears the GitHub retry pause
  [--once] [--closed-admission] CONFIG.json  Runs the controller
  --closed-admission                     Reconcile and recover without dispatching for this process
Use SWITCHYARD_DB_PATH to select the SQLite database.
Operating guide: https://github.com/cellgraph/switchyard/blob/main/docs/cli.md (docs/cli.md)`);
    return;
  }
  if (args.length === 1 && args[0] === "--guide") {
    process.stdout.write(readFileSync(new URL("../docs/cli.md", import.meta.url), "utf8"));
    return;
  }
  if (args[0] === "status") {
    if (args.length > 2 || (args.length === 2 && args[1] !== "--json"))
      throw new Error("Usage: status [--json]");
    const store = new WorkflowStore(dbPath, true);
    try {
      const status = operationalStatus(store);
      console.info(args[1] === "--json" ? JSON.stringify(status, null, 2) : statusText(status));
    } finally {
      store.close();
    }
    return;
  }
  if (
    runPrCommand(args, dbPath) ||
    (await runPlanCommand(args, dbPath, makeReader)) ||
    (await runAgentCommand(args, dbPath))
  )
    return;
  if (args[0] === "--review-status") {
    const workflowId = args[1];
    if (args.length !== 2 || !workflowId) throw new Error("Usage: --review-status WORKFLOW_ID");
    const store = new WorkflowStore(dbPath, true);
    try {
      const workflow = store.getWorkflow(workflowId);
      if (!workflow) throw new Error(`Workflow ${workflowId} does not exist.`);
      console.info(
        JSON.stringify({
          workflowId,
          headSha: workflow.headSha,
          reviews: store.reviews().list(workflowId),
        }),
      );
    } finally {
      store.close();
    }
    return;
  }
  if (args[0] === "--worker-status") {
    if (args.length !== 1) throw new Error("Usage: --worker-status");
    const store = new WorkflowStore(dbPath, true);
    try {
      console.info(JSON.stringify(workerStatus(store)));
    } finally {
      store.close();
    }
    return;
  }
  if (args.length === 1 && args[0] === "--resume-github") {
    const store = new WorkflowStore(dbPath);
    try {
      const resumed = resumeGitHubAfterSecondaryLimit(store.githubRateLimits());
      console.info(
        resumed
          ? "GitHub retry pause cleared. The last recorded retry deadline still applies."
          : "GitHub retries are already enabled.",
      );
    } finally {
      store.close();
    }
    return;
  }
  const { values, positionals } = parseArgs({
    args,
    options: {
      once: { type: "boolean" },
      "closed-admission": { type: "boolean" },
    },
    allowPositionals: true,
  });
  const [configPath] = positionals;
  if (!configPath || positionals.length !== 1)
    throw new Error("Usage: npm start -- [--once] [--closed-admission] CONFIG.json");
  const onceOnly = values.once ?? false;
  const closedAdmission = values["closed-admission"] ?? false;

  const telegram = telegramFromEnvironment(process.env, console.error);
  const config = loadConfig(configPath);
  const store = new WorkflowStore(dbPath);
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  const reportError = (message: string) => console.error(message);
  const admission = new AbortController();
  const canAdmit = () => !closedAdmission && !admission.signal.aborted;
  const deadline = new AbortController();
  let drainTimer: NodeJS.Timeout | undefined;
  let exitTimer: NodeJS.Timeout | undefined;
  let server: ReturnType<typeof createWebhookServer> | undefined;
  let listenerClosed: Promise<void> | undefined;
  function closeListener() {
    if (!server || listenerClosed) return;
    const listener = server;
    listenerClosed = new Promise<void>((resolve) => listener.close(() => resolve()));
    listener.closeAllConnections();
  }
  const stop = () => {
    if (admission.signal.aborted) return;
    admission.abort();
    closeListener();
    drainTimer = setTimeout(() => {
      reportError("Controller shutdown deadline expired.");
      deadline.abort();
      // Dependencies can ignore cancellation. The OS closes SQLite on process exit.
      exitTimer = setTimeout(() => process.exit(1), 1000);
      process.exitCode = 1;
    }, 90_000);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  try {
    const app = makeAppClient(store, config.repositories, config.checkApps);
    const github = createGitHubReader(app, config.checkApps);
    const executions = store.agentExecutions();
    const rex = createRexExecution(
      executions,
      undefined,
      deadline.signal,
      async (scope, signal) => {
        const bot = config.githubAppBot;
        const target = config.repositories.find(
          (entry) =>
            entry.repository === scope.target.repository &&
            entry.installationId === scope.target.installationId,
        );
        if (!target || !bot || bot.id !== scope.producerId)
          throw new Error("Publication is outside configured App scope.");
        const { value } = await app.issuePublicationToken({ ...scope, target }, signal);
        return { value, repository: target.repository, bot };
      },
    );
    const execute = createAgentController(executions, undefined, rex).execute;
    const reconcile = createReconciler(
      store,
      github,
      (target) => config.requiredChecks.get(target.repository) ?? null,
    );
    const coordinator = createPrCoordinator({
      store,
      github,
      reconcile,
      execute,
      inspect: rex.inspect,
      canAdmit,
      otherExecutions: () => planBlockingExecutions(store),
    });
    const planCoordinator = createPlanCoordinator({
      store,
      github,
      execute,
      inspect: rex.inspect,
      canAdmit,
    });
    const controller = createController({
      store,
      repositories: config.repositories,
      github,
      reconcile,
      coordinate: async (target, signal) =>
        coordinator(
          target,
          config.workflows.get(target.repository),
          signal,
          await planCoordinator.pullGate(target, signal),
        ),
      coordinatePlans: (target, signal) =>
        planCoordinator.coordinate(target, config.workflows.get(target.repository), signal),
      reportError,
      signal: deadline.signal,
      admission: admission.signal,
    });

    console.info(JSON.stringify({ event: "controller_admission", open: canAdmit() }));
    if (!onceOnly && secret) {
      const port = Number(process.env.SWITCHYARD_WEBHOOK_PORT ?? "3000");
      if (!positiveInteger(port) || port > 65_535) throw new Error("Invalid webhook port.");
      server = createWebhookServer({ secret, notify: controller.notify, reportError });
      server.listen(port, "127.0.0.1");
      try {
        await once(server, "listening", { signal: admission.signal });
      } catch (error) {
        if (admission.signal.aborted) return;
        throw error;
      }
      console.info(`GitHub webhook receiver listening on 127.0.0.1:${port}.`);
    }
    const succeeded = await runController({
      controller,
      store,
      repositories: config.repositories,
      reconcileIntervalMs: config.reconcileIntervalMs,
      onceOnly,
      signal: admission.signal,
      deadline: deadline.signal,
      telegram,
      log: (entry) => console.info(JSON.stringify(entry)),
    });
    if (onceOnly && !succeeded) process.exitCode = 1;
  } finally {
    try {
      closeListener();
      await listenerClosed;
    } finally {
      // Detached discovery I/O can still hold an event-loop handle if it ignores abort.
      drainTimer?.unref();
      exitTimer?.unref();
      store.close();
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
  }
}

await main().catch((error: unknown) => {
  console.error(describeError(error));
  process.exitCode = 1;
});
