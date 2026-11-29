import type { GitHubReader, PullRequestTarget } from "./github-api.ts";
import {
  GitHubDrainError,
  GitHubRateLimitError,
  isSecondaryLimitPaused,
  GitHubTransientError,
  pullRequestRetryKey,
  repositoryRetryKey,
  retireInactiveGitHubRetry,
  tokenRetryKey,
  type GitHubRepository,
} from "./github-app.ts";
import { PullRequestHeadChangedError } from "./reconcile.ts";
import { localProcessAlive, type WorkflowStore } from "./store.ts";
import type { ReconcileHint } from "./webhook.ts";
import { isOperatorHeld } from "./workflow.ts";

const retryDelayMs = 30_000;

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown controller error.";
}

export function createGitHubRetryOwnerCheck(
  store: WorkflowStore,
  repositories: readonly GitHubRepository[],
) {
  return (key: string): boolean =>
    repositories.some((target) => {
      if (key === repositoryRetryKey(target) || key === tokenRetryKey(target)) return true;
      const prefix = `pr:${target.installationId}:${target.repository}:`;
      if (!key.startsWith(prefix)) return false;
      const workflow = store.findWorkflow(target.repository, Number(key.slice(prefix.length)));
      // A PR stopped by GitHub is still observed for reopen or renewed eligibility.
      return !isOperatorHeld(workflow) && workflow?.githubStatus !== "merged";
    });
}

export function workerStatus(store: WorkflowStore) {
  const worker = store.workerRecord();
  if (!worker) return { state: "never_started", pullRequests: [] };
  return {
    ...worker,
    state: worker.stoppedAt ? "stopped" : localProcessAlive(worker.pid) ? "running" : "interrupted",
    pullRequests: worker.repositories.flatMap(({ repository }) =>
      store.listWorkflows(repository).map((workflow) => ({
        ...workflow.identity,
        workflowId: workflow.id,
        state: workflow.state,
        githubStatus: workflow.githubStatus,
        headSha: workflow.headSha,
        attention: isOperatorHeld(workflow) ? workflow.state : null,
        reason: workflow.escalationReason,
      })),
    ),
  };
}

export function createController({
  store,
  repositories,
  github,
  reconcile,
  coordinate,
  coordinatePlans,
  reportError,
  signal,
  deadline = signal,
  now = Date.now,
}: {
  store: WorkflowStore;
  repositories: readonly GitHubRepository[];
  github: Pick<GitHubReader, "listOpenPullRequests" | "completeReconciliation">;
  reconcile: (target: PullRequestTarget, signal?: AbortSignal, complete?: boolean) => Promise<void>;
  coordinate?: (target: PullRequestTarget, signal?: AbortSignal) => Promise<boolean>;
  coordinatePlans?: (target: GitHubRepository, signal?: AbortSignal) => Promise<void>;
  reportError: (message: string) => void;
  signal?: AbortSignal;
  deadline?: AbortSignal;
  now?: () => number;
}) {
  const enabled = new Map(repositories.map((target) => [target.repository, target]));
  const isRetryOwnerActive = createGitHubRetryOwnerCheck(store, repositories);
  const rateLimits = store.githubRateLimits();
  const pr = store.prWorkflows();
  const retries = store.reconciliationRetries();
  let pending = new Map<GitHubRepository, { discover: boolean; pullRequests: Set<number> }>();
  let wake = Promise.withResolvers<void>();
  let running: Promise<boolean> | undefined;

  async function attempt(
    target: GitHubRepository,
    pullRequest: number | undefined,
    observe: () => Promise<void>,
  ): Promise<boolean> {
    if (signal?.aborted) return false;
    const key =
      pullRequest === undefined
        ? repositoryRetryKey(target)
        : pullRequestRetryKey(target, pullRequest);
    const label =
      pullRequest === undefined ? target.repository : `${target.repository}#${pullRequest}`;
    const retryDeadline = retries.get(key) ?? 0;
    if (retryDeadline > now()) {
      reportError(
        `${label}: GitHub reconciliation deferred until ${new Date(retryDeadline).toISOString()}.`,
      );
      return false;
    }
    try {
      await observe();
      retries.delete(key);
      return true;
    } catch (error) {
      if (error instanceof GitHubDrainError && (signal?.aborted || deadline?.aborted)) return false;
      if (error instanceof GitHubTransientError || error instanceof PullRequestHeadChangedError)
        retries.extend(
          [key],
          (error instanceof GitHubTransientError ? error.retryAt : undefined) ??
            now() + retryDelayMs,
        );
      const retryAt =
        error instanceof GitHubRateLimitError || error instanceof GitHubTransientError
          ? error.retryAt
          : undefined;
      const retryMessage =
        retryAt !== undefined && retryAt > now()
          ? ` Retry deadline ${new Date(retryAt).toISOString()}.`
          : "";
      reportError(`${label}: ${describeError(error)}${retryMessage}`);
      return false;
    }
  }

  async function pass(selection: typeof pending): Promise<boolean> {
    const abandoned = store.agentExecutions().recover();
    if (abandoned) reportError(`Recovered ${abandoned} agent execution(s) with unknown outcomes.`);
    retries.prune(now());
    retireInactiveGitHubRetry(rateLimits, isRetryOwnerActive);
    let succeeded = true;
    for (const [target, selectionEntry] of selection) {
      if (!selectionEntry.discover) continue;
      for (const workflow of store.listWorkflows(target.repository)) {
        if (signal?.aborted) return false;
        const { pullRequest } = workflow.identity;
        if (workflow.githubStatus !== "merged") selectionEntry.pullRequests.add(pullRequest);
        else if (coordinate && pr.needsExecutionRecovery(workflow.id)) {
          try {
            await coordinate({ ...target, pullRequest }, deadline);
          } catch (error) {
            if (error instanceof GitHubDrainError && deadline?.aborted) return false;
            reportError(`${workflow.id}: ${describeError(error)}`);
            succeeded = false;
          }
        }
      }
    }
    const secondary = rateLimits.get("secondary");
    if (secondary && (isSecondaryLimitPaused(secondary) || secondary.retryAt > now())) {
      reportError(
        isSecondaryLimitPaused(secondary)
          ? new GitHubRateLimitError(secondary.retryAt, undefined, true).message
          : `GitHub reconciliation deferred until ${new Date(secondary.retryAt).toISOString()}.`,
      );
      return false;
    }
    for (const [target, { discover, pullRequests }] of selection) {
      if (signal?.aborted) return false;
      let discovered = false;
      if (discover) {
        for (const { pullRequest } of pr.requests(target.repository)) pullRequests.add(pullRequest);
        if (coordinatePlans) {
          for (const plan of store.plans().list(target.repository)) {
            const publication = plan.increments.find(({ merge }) => !merge)?.publication;
            if (
              publication &&
              store.findWorkflow(target.repository, publication.pullRequest)?.githubStatus !==
                "merged"
            )
              pullRequests.add(publication.pullRequest);
          }
        }
        discovered = await attempt(target, undefined, async () => {
          for (const number of await github.listOpenPullRequests(target, signal))
            pullRequests.add(number);
          if (!coordinatePlans) github.completeReconciliation(target);
          // An untracked PR absent from a complete listing has no active retry owner.
          const prefix = `pr:${target.installationId}:${target.repository}:`;
          retireInactiveGitHubRetry(
            rateLimits,
            (key) =>
              isRetryOwnerActive(key) &&
              (!key.startsWith(prefix) || pullRequests.has(Number(key.slice(prefix.length)))),
          );
        });
        if (!discovered) succeeded = false;
      }
      for (const pullRequest of pullRequests) {
        if (signal?.aborted) return false;
        if (
          !(await attempt(target, pullRequest, async () => {
            const selected = { ...target, pullRequest };
            await reconcile(selected, deadline, !coordinate);
            pr.acknowledge(target.repository, pullRequest);
            if (coordinate) {
              if (await coordinate(selected, deadline)) schedule(target, pullRequest);
              github.completeReconciliation(target, pullRequest);
            }
          }))
        )
          succeeded = false;
      }
      if (
        coordinatePlans &&
        discover &&
        !(await attempt(target, undefined, async () => {
          await coordinatePlans(target, deadline);
          // Both discovery steps share the repository secondary-rate-limit retry owner.
          if (discovered) github.completeReconciliation(target);
        }))
      )
        succeeded = false;
    }
    retireInactiveGitHubRetry(rateLimits, isRetryOwnerActive);
    return succeeded && !signal?.aborted;
  }

  function schedule(target: GitHubRepository, pullRequest: number | null) {
    if (signal?.aborted) return;
    let selection = pending.get(target);
    if (!selection) {
      selection = { discover: false, pullRequests: new Set() };
      pending.set(target, selection);
    }
    if (pullRequest === null) selection.discover = true;
    else selection.pullRequests.add(pullRequest);
    wake.resolve();
  }

  return {
    notify(hint: ReconcileHint) {
      const target = enabled.get(hint.repository);
      if (!target || hint.installationId !== target.installationId || signal?.aborted) return;
      schedule(target, hint.pullRequest);
    },

    scheduleSweep() {
      for (const target of enabled.values()) schedule(target, null);
    },

    async waitForWork() {
      const stop = () => wake.resolve();
      if (pending.size || signal?.aborted) return;
      signal?.addEventListener("abort", stop, { once: true });
      try {
        await wake.promise;
      } finally {
        signal?.removeEventListener("abort", stop);
      }
    },

    runPass() {
      if (running) return running;
      if (signal?.aborted || !pending.size) return Promise.resolve(!signal?.aborted);
      const selection = pending;
      pending = new Map();
      wake = Promise.withResolvers<void>();
      running = pass(selection).finally(() => {
        running = undefined;
      });
      return running;
    },
  };
}

export async function runController({
  controller,
  store,
  repositories,
  reconcileIntervalMs,
  onceOnly,
  signal,
  log,
  now = Date.now,
}: {
  controller: ReturnType<typeof createController>;
  store: WorkflowStore;
  repositories: GitHubRepository[];
  reconcileIntervalMs: number;
  onceOnly: boolean;
  signal: AbortSignal;
  log: (entry: Record<string, unknown>) => void;
  now?: () => number;
}): Promise<boolean> {
  const at = () => new Date(now()).toISOString();
  const claim = store.claimWorker(repositories, reconcileIntervalMs, at());
  if (!claim) throw new Error("A reconciliation worker already owns this SQLite database.");
  const workerId = claim.record.id;
  const report = (event: string, details = {}) =>
    log({ timestamp: at(), workerId, event, ...details });
  const periodic = onceOnly
    ? undefined
    : setInterval(controller.scheduleSweep, reconcileIntervalMs);
  const stopTimer = () => clearInterval(periodic);
  signal.addEventListener("abort", stopTimer, { once: true });
  try {
    report("worker_started", {
      pid: process.pid,
      repositories,
      interruptedRun: claim.interruptedRun,
    });
    controller.scheduleSweep();
    while (!signal.aborted) {
      await controller.waitForWork();
      if (signal.aborted) break;
      store.updateWorker(workerId, { lastPassStartedAt: at() });
      const succeeded = await controller.runPass();
      store.updateWorker(workerId, { lastPassFinishedAt: at(), lastPassSucceeded: succeeded });
      report("reconciliation_finished", { succeeded });
      if (onceOnly) return succeeded;
    }
    return false;
  } finally {
    signal.removeEventListener("abort", stopTimer);
    stopTimer();
    store.updateWorker(workerId, { stoppedAt: at() });
    report("worker_stopped", { interrupted: signal.aborted });
  }
}
