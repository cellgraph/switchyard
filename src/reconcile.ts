import type { GitHubReader, PullRequestState, PullRequestTarget } from "./github-api.ts";
import { checkGitHubDrain, GitHubDrainError, githubRetryError } from "./github-app.ts";
import type { GitHubObservationWriter, WorkflowStore } from "./store.ts";
import {
  isActive,
  isOperatorHeld,
  requiredChecksPass,
  type CheckEvidence,
  type GitHubPullRequestStatus,
  type Workflow,
} from "./workflow.ts";

export class PullRequestHeadChangedError extends Error {
  constructor(message = "Pull request head changed during reconciliation.") {
    super(message);
  }
}

class SupersededObservationError extends PullRequestHeadChangedError {
  constructor() {
    super("A newer GitHub reconciliation superseded this observation.");
  }
}

export function canReadPullRequestChecks(
  store: WorkflowStore,
  repository: string,
  pullRequest: number,
): boolean {
  return !isOperatorHeld(store.findWorkflow(repository, pullRequest));
}

export function statusOf(snapshot: PullRequestState, repository: string): GitHubPullRequestStatus {
  if (snapshot.merged) return "merged";
  if (snapshot.state === "closed") return "closed";
  if (snapshot.headRepository !== repository) return "fork";
  return snapshot.draft ? "draft" : "eligible";
}

export function observePullRefresh(
  store: WorkflowStore,
  { repository, pullRequest }: PullRequestTarget,
  unchanged: () => boolean = () => true,
) {
  const generation = store.beginGitHubObservation(repository, pullRequest);
  return (snapshot: PullRequestState) => {
    const status = statusOf(snapshot, repository);
    if (
      !generation.apply((observation) => {
        const workflow = store.findWorkflow(repository, pullRequest);
        if (
          workflow &&
          unchanged() &&
          (status !== "eligible" || workflow.headSha !== snapshot.headSha)
        ) {
          // The reconciliation path owns enrollment and reactivation.
          if (status === "eligible" && !isActive(workflow) && !isOperatorHeld(workflow)) return;
          observation.transition(workflow.id, {
            type: "github_pull_request",
            status,
            sha: snapshot.headSha,
          });
        }
      })
    )
      throw new SupersededObservationError();
  };
}

export function createReconciler(
  store: WorkflowStore,
  github: Pick<GitHubReader, "readPullRequest" | "readChecks" | "completeReconciliation">,
  requiredChecks: (target: PullRequestTarget) => string[] | null = () => null,
) {
  return async (
    target: PullRequestTarget,
    signal?: AbortSignal,
    complete = true,
  ): Promise<void> => {
    checkGitHubDrain(signal);
    const { repository, pullRequest } = target;
    const findWorkflow = () => store.findWorkflow(repository, pullRequest);
    const generation = store.beginGitHubObservation(repository, pullRequest);
    const pr = store.prWorkflows();
    const workflow = findWorkflow();
    const readyGuard =
      workflow?.state === "ready" ? { workflow, version: pr.version(workflow.id) } : null;
    function apply(run: (observation: GitHubObservationWriter) => void): void {
      if (!generation.apply(run)) throw new SupersededObservationError();
    }

    function observe(
      snapshot: PullRequestState,
      status: GitHubPullRequestStatus,
      observation: GitHubObservationWriter,
    ): Workflow | null {
      const current = findWorkflow();
      if (!current && status !== "eligible") return null;
      const id = current?.id ?? `${repository}#${pullRequest}`;
      if (!current) {
        store.createWorkflow({
          id,
          identity: { repository, pullRequest },
          state: "awaiting_review",
          headSha: snapshot.headSha,
          requiredChecks: null,
          checks: [],
          escalationReason: null,
        });
      }
      return observation.transition(id, {
        type: "github_pull_request",
        status,
        sha: snapshot.headSha,
      });
    }

    function recordChecks(
      observation: GitHubObservationWriter,
      current: Workflow,
      evidence: CheckEvidence[],
      configuredNames = requiredChecks(target),
    ) {
      observation.transition(current.id, {
        type: "checks_received",
        evidence,
        configuredNames,
      });
    }

    function clearCurrentChecks() {
      apply((observation) => {
        const current = findWorkflow();
        if (isActive(current)) recordChecks(observation, current, []);
      });
    }

    try {
      const start = await github.readPullRequest(target, signal);
      const status = statusOf(start, repository);
      let active = status === "eligible";
      apply((observation) => {
        const tracked = findWorkflow();
        if (status !== "eligible" || isOperatorHeld(tracked)) {
          observe(start, status, observation);
          active = false;
        } else if (isActive(tracked)) {
          observe(start, status, observation);
        }
      });
      if (!active) {
        if (complete) github.completeReconciliation(target, pullRequest);
        return;
      }

      let checks: CheckEvidence[] | undefined;
      let checkError: unknown;
      try {
        checkGitHubDrain(signal);
        checks = await github.readChecks(target, start.headSha, signal);
      } catch (error) {
        checkError = error;
      }

      if (checkError instanceof GitHubDrainError) throw checkError;
      if (isOperatorHeld(findWorkflow())) {
        const retry = githubRetryError([checkError]);
        if (retry) throw retry;
        return;
      }
      let latest: PullRequestState;
      try {
        checkGitHubDrain(signal);
        latest = await github.readPullRequest(target, signal);
      } catch (error) {
        if (
          error instanceof GitHubDrainError &&
          readyGuard?.workflow.headSha === start.headSha &&
          checks
        ) {
          const configuredNames = requiredChecks(target);
          const exactChecks = checks.filter(({ sha }) => sha === start.headSha);
          // A complete CI refresh can disprove an existing handoff even if head revalidation is canceled.
          if (
            !requiredChecksPass({
              ...readyGuard.workflow,
              checks: exactChecks,
              requiredChecks: configuredNames,
            })
          ) {
            apply((observation) => {
              const current = findWorkflow();
              if (current?.state === "ready" && pr.unchanged(readyGuard))
                recordChecks(observation, current, exactChecks, configuredNames);
            });
          }
        }
        throw githubRetryError([checkError, error]) ?? error;
      }

      const latestStatus = statusOf(latest, repository);
      const headChanged = latest.headSha !== start.headSha;
      let activeAtEnd = false;
      apply((observation) => {
        const tracked = findWorkflow();
        activeAtEnd = latestStatus === "eligible" && !isOperatorHeld(tracked);
        // Require a stable, eligible observation before enrolling or reactivating.
        if (activeAtEnd && headChanged && !isActive(tracked)) return;
        const updated = observe(latest, latestStatus, observation);
        if (activeAtEnd && updated && !headChanged)
          recordChecks(observation, updated, checks ?? []);
      });

      const retry = githubRetryError([checkError]);
      if (retry) throw retry;
      if (activeAtEnd && headChanged) throw new PullRequestHeadChangedError();
      if (activeAtEnd && !checks) throw checkError;
      if (complete) github.completeReconciliation(target, pullRequest);
    } catch (error) {
      if (error instanceof SupersededObservationError || error instanceof GitHubDrainError)
        throw error;
      clearCurrentChecks();
      throw error;
    }
  };
}
