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
  const pr = store.prWorkflows();
  const executions = store.agentExecutions();
  return (key: string): boolean =>
    repositories.some((target) => {
      if (key === repositoryRetryKey(target) || key === tokenRetryKey(target)) return true;
      const prefix = `pr:${target.installationId}:${target.repository}:`;
      if (!key.startsWith(prefix)) return false;
      const workflow = store.findWorkflow(target.repository, Number(key.slice(prefix.length)));
      // A PR stopped by GitHub is still observed for reopen or renewed eligibility.
      if (isOperatorHeld(workflow)) return false;
      if (workflow?.githubStatus !== "merged") return true;
      const pending = pr
        .list(workflow.id)
        .findLast((assignment) => !assignment.proof && !assignment.superseded);
      if (!pending) return false;
      const execution = executions.get(pending.executionId);
      return (
        execution?.status === "unknown" &&
        !execution.remote?.resultDigest &&
        Boolean(pr.resumedOutcomeRecovery(workflow.id, pending.executionId))
      );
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
  admission = signal,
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
  admission?: AbortSignal;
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
  const stopping = () => Boolean(admission?.aborted || signal?.aborted);

  async function discoverPullRequests(target: GitHubRepository): Promise<number[]> {
    if (!admission) return github.listOpenPullRequests(target, signal);
    const stopped = Promise.withResolvers<number[]>();
    const stop = () => stopped.resolve([]);
    admission.addEventListener("abort", stop, { once: true });
    try {
      return await Promise.race([github.listOpenPullRequests(target, admission), stopped.promise]);
    } finally {
      admission.removeEventListener("abort", stop);
    }
  }

  async function attempt(
    target: GitHubRepository,
    pullRequest: number | undefined,
    observe: () => Promise<void>,
    operationSignal = signal,
  ): Promise<boolean> {
    if (stopping()) return false;
    const key =
      pullRequest === undefined
        ? repositoryRetryKey(target)
        : pullRequestRetryKey(target, pullRequest);
    const label =
      pullRequest === undefined ? target.repository : `${target.repository}#${pullRequest}`;
    const deadline = retries.get(key) ?? 0;
    if (deadline > now()) {
      reportError(
        `${label}: GitHub reconciliation deferred until ${new Date(deadline).toISOString()}.`,
      );
      return false;
    }
    try {
      await observe();
      if (operationSignal?.aborted) return false;
      retries.delete(key);
      return true;
    } catch (error) {
      if (operationSignal?.aborted || error instanceof GitHubDrainError) return false;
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
      const deadline =
        retryAt !== undefined && retryAt > now()
          ? ` Retry deadline ${new Date(retryAt).toISOString()}.`
          : "";
      reportError(`${label}: ${describeError(error)}${deadline}`);
      return false;
    }
  }

  async function pass(selection: typeof pending): Promise<boolean> {
    const abandoned = store.agentExecutions().recover();
    if (abandoned) reportError(`Recovered ${abandoned} agent execution(s) with unknown outcomes.`);
    retries.prune(now());
    retireInactiveGitHubRetry(rateLimits, isRetryOwnerActive);
    let succeeded = true;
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
      if (stopping()) return false;
      let discovered = false;
      if (discover) {
        for (const workflow of store.listWorkflows(target.repository)) {
          if (
            workflow.githubStatus !== "merged" ||
            (coordinate && pr.needsExecutionRecovery(workflow.id))
          )
            pullRequests.add(workflow.identity.pullRequest);
        }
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
        discovered = await attempt(
          target,
          undefined,
          async () => {
            for (const number of await discoverPullRequests(target)) pullRequests.add(number);
            if (admission?.aborted) return;
            if (!coordinatePlans) github.completeReconciliation(target);
            // An untracked PR absent from a complete listing has no active retry owner.
            const prefix = `pr:${target.installationId}:${target.repository}:`;
            retireInactiveGitHubRetry(
              rateLimits,
              (key) =>
                isRetryOwnerActive(key) &&
                (!key.startsWith(prefix) || pullRequests.has(Number(key.slice(prefix.length)))),
            );
          },
          admission,
        );
        if (!discovered) succeeded = false;
      }
      for (const pullRequest of pullRequests) {
        if (stopping()) return false;
        if (
          !(await attempt(target, pullRequest, async () => {
            const selected = { ...target, pullRequest };
            const workflow = store.findWorkflow(target.repository, pullRequest);
            if (workflow?.githubStatus !== "merged") {
              await reconcile(selected, signal, !coordinate);
              if (signal?.aborted) return;
              pr.acknowledge(target.repository, pullRequest);
            } else if (!coordinate || !pr.needsExecutionRecovery(workflow.id)) {
              return;
            }
            if (coordinate) {
              if (await coordinate(selected, signal)) schedule(target, pullRequest);
              if (signal?.aborted) return;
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
          await coordinatePlans(target, signal);
          // Both discovery steps share the repository secondary-rate-limit retry owner.
          if (signal?.aborted) return;
          if (discovered) github.completeReconciliation(target);
        }))
      )
        succeeded = false;
    }
    if (stopping()) return false;
    retireInactiveGitHubRetry(rateLimits, isRetryOwnerActive);
    return succeeded;
  }

  function schedule(target: GitHubRepository, pullRequest: number | null) {
    if (stopping()) return;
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
      if (!target || hint.installationId !== target.installationId) return;
      schedule(target, hint.pullRequest);
    },

    scheduleSweep() {
      for (const target of enabled.values()) schedule(target, null);
    },

    async waitForWork() {
      const stop = () => wake.resolve();
      if (pending.size || stopping()) return;
      admission?.addEventListener("abort", stop, { once: true });
      try {
        await wake.promise;
      } finally {
        admission?.removeEventListener("abort", stop);
      }
    },

    runPass() {
      if (running) return running;
      if (stopping() || !pending.size) return Promise.resolve(!stopping());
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
  const work = { sweepPending: false };
  let unavailableSince = claim.record.fullSweepUnavailableSince ?? null;
  const scheduleSweep = () => {
    work.sweepPending = true;
    controller.scheduleSweep();
  };
  const periodic = onceOnly ? undefined : setInterval(scheduleSweep, reconcileIntervalMs);
  const stopTimer = () => clearInterval(periodic);
  const recordStopping = () => {
    stopTimer();
    store.updateWorker(workerId, { stoppingAt: at() });
  };
  signal.addEventListener("abort", recordStopping, { once: true });
  try {
    report("worker_started", {
      pid: process.pid,
      repositories,
      interruptedRun: claim.interruptedRun,
    });
    scheduleSweep();
    while (!signal.aborted) {
      await controller.waitForWork();
      if (signal.aborted) break;
      const full = work.sweepPending;
      work.sweepPending = false;
      const started = at();
      if (full) unavailableSince ??= started;
      store.updateWorker(workerId, {
        lastPassStartedAt: started,
        ...(full && { fullSweepUnavailableSince: unavailableSince }),
      });
      const succeeded = await controller.runPass();
      const finished = at();
      if (full && succeeded && !signal.aborted) unavailableSince = null;
      store.updateWorker(workerId, {
        lastPassFinishedAt: finished,
        lastPassSucceeded: succeeded,
        ...(full &&
          !signal.aborted && {
            lastFullSweepAt: finished,
            lastFullSweepSucceeded: succeeded,
            fullSweepUnavailableSince: unavailableSince,
            ...(succeeded && { lastSuccessfulFullSweepAt: finished }),
          }),
      });
      report("reconciliation_finished", { succeeded });
      if (onceOnly) return succeeded;
    }
    return false;
  } finally {
    stopTimer();
    signal.removeEventListener("abort", recordStopping);
    store.updateWorker(workerId, { stoppedAt: at() });
    report("worker_stopped", { interrupted: signal.aborted });
  }
}
