import type { ExecutionRecord } from "./agent-store.ts";
import { controllerHealth, reconciliationGrace, senderStaleMs } from "./operational-health.ts";
import { planSummary } from "./plan-command.ts";
import { currentIncrement } from "./plan-store.ts";
import type { WorkflowStore } from "./store.ts";
import { isOperatorHeld } from "./workflow.ts";

export function operationalStatus(store: WorkflowStore, now = Date.now()) {
  const observedAt = new Date(now).toISOString();
  const worker = store.workerRecord();
  const health = controllerHealth(worker, now);
  const grace = reconciliationGrace(worker?.reconcileIntervalMs);
  const freshness = (at: string | null, limit = grace) =>
    at === null ? "missing" : now - Date.parse(at) >= limit ? "stale" : "current";
  const executionRef = ({ id, status, sessionId, remote }: ExecutionRecord) => ({
    id,
    status,
    sessionId,
    blockId: remote?.blockId ?? remote?.acknowledgedBlockId ?? null,
    inspect: `agent status ${id}`,
  });
  const executions = Map.groupBy(
    store.agentExecutions().active(),
    ({ assignmentId }) => assignmentId,
  );
  const refs = (assignmentId: string) => {
    const active = executions.get(assignmentId) ?? [];
    executions.delete(assignmentId);
    return active.map(executionRef);
  };
  const pr = store.prWorkflows();
  const workflows = store.listWorkflows().map((workflow) => {
    const { id, identity, state, headSha, requiredChecks, checks } = workflow;
    const { githubObservedAt, checksObservedAt } = store.workflowObservation(id);
    const inspect = `workflow inspect ${identity.repository}#${identity.pullRequest}`;
    return {
      id,
      ...identity,
      state,
      githubStatus: workflow.githubStatus ?? null,
      headSha,
      inspect,
      githubObservedAt,
      githubFreshness: freshness(githubObservedAt),
      ci: {
        headSha,
        observedAt: checksObservedAt,
        freshness: freshness(checksObservedAt),
        requiredChecks:
          requiredChecks?.map((name) => ({
            name,
            outcome:
              checks.find((check) => check.name === name && check.sha === headSha)?.outcome ??
              "missing",
          })) ?? null,
      },
      attention:
        pr.attention(id) ??
        (state === "ready" && workflow.githubStatus === "eligible"
          ? {
              reason: "The PR is ready for human acceptance.",
              action: "Inspect the current exact head and accept in GitHub when authorized.",
              references: [inspect],
            }
          : state === "stopped" && isOperatorHeld(workflow)
            ? {
                reason: workflow.escalationReason,
                action: "Review the operator hold before authorizing a resume.",
                references: [inspect],
              }
            : null),
      assignments: pr.list(id).flatMap((assignment) => {
        const active = refs(assignment.id);
        return active.length ||
          (!assignment.superseded && !assignment.claim && assignment.headSha === headSha)
          ? [
              {
                id: assignment.id,
                headSha: assignment.headSha,
                executionId: assignment.executionId,
                executions: active,
              },
            ]
          : [];
      }),
    };
  });
  const plans = store
    .plans()
    .list()
    .map((plan) => {
      const increment = currentIncrement(plan);
      return {
        ...planSummary(store, plan),
        completedIncrements: plan.increments.filter(({ merge }) => merge !== null).length,
        inspect: `plan inspect ${plan.id}`,
        assignments: plan.increments.flatMap((item) =>
          item.assignments.flatMap((assignment) => {
            const active = refs(assignment.id);
            return active.length ||
              (item === increment && !assignment.claim && assignment === item.assignments.at(-1))
              ? [
                  {
                    id: assignment.id,
                    increment: item.number,
                    branch: assignment.branch,
                    executions: active,
                  },
                ]
              : [];
          }),
        ),
      };
    });
  const delivery = store.notifications().deliveryStatus();
  return {
    observedAt,
    plans,
    workflows,
    standaloneAssignments: [...executions].map(([id, active]) => ({
      id,
      executions: active.map(executionRef),
    })),
    outbox: {
      ...delivery,
      senderFreshness: freshness(delivery.senderProgressAt as string | null, senderStaleMs),
    },
    reconciliation: { ...health, worker },
  };
}

export function statusText(status: ReturnType<typeof operationalStatus>) {
  const lines = [`Switchyard status at ${status.observedAt}`];
  const { worker, state } = status.reconciliation;
  lines.push(
    `Reconciliation ${state}. Last pass ${worker?.lastPassFinishedAt ?? "unknown"}.`,
    `Last full sweep ${worker?.lastFullSweepAt ?? "unknown"} (${worker?.lastFullSweepSucceeded === true ? "successful" : worker?.lastFullSweepSucceeded === false ? "unsuccessful" : "unknown"}). Last successful sweep ${worker?.lastSuccessfulFullSweepAt ?? "unknown"}.`,
  );
  if (worker?.fullSweepUnavailableSince)
    lines.push(`Full sweep pending or unavailable since ${worker.fullSweepUnavailableSince}.`);
  const { outbox } = status;
  lines.push(
    `Sender ${outbox.senderFreshness} (${outbox.senderProgressAt ?? "unknown"}). Pending ${outbox.backlog.pending ?? 0}, oldest ${outbox.backlog.oldestPending ? `#${outbox.backlog.oldestPending.id} observed ${outbox.backlog.oldestPending.observedAt}` : "none"}, failed ${outbox.failed}.`,
  );
  if (outbox.lastDelivery)
    lines.push(
      `Last delivery #${outbox.lastDelivery.id} at ${outbox.lastDelivery.deliveredAt}, message ${outbox.lastDelivery.messageId ?? "unknown"}.`,
    );
  for (const failure of outbox.failures)
    lines.push(
      `Delivery #${failure.id}: ${failure.failure}, attempts ${failure.attempts}, ${failure.failedAt ? "failed" : failure.retryAt === null ? "queued" : `retry at ${new Date(Number(failure.retryAt)).toISOString()}`}.`,
    );
  const attention = (
    entry: { reason: string | null; action: string; references: string[] } | null,
  ) => {
    if (entry)
      lines.push(
        `  Attention: ${entry.reason}\n  Action: ${entry.action}\n  References: ${entry.references.join(", ")}`,
      );
  };
  const assignments = (
    items: { id: string; executions: { id: string; status: string; inspect: string }[] }[],
  ) => {
    for (const assignment of items) {
      lines.push(`  Assignment ${assignment.id}`);
      for (const execution of assignment.executions)
        lines.push(
          `    Execution ${execution.id} (${execution.status}). Inspect with ${execution.inspect}.`,
        );
    }
  };
  for (const plan of status.plans) {
    lines.push(
      `Plan ${plan.id} (${plan.repository}, ${plan.state}), revision ${plan.revision}, ${plan.completedIncrements}/${plan.totalIncrements} complete, current increment ${plan.increment ?? "none"}.`,
      `  Inspect with ${plan.inspect}.`,
    );
    if (plan.pullRequest !== null)
      lines.push(`  Associated PR ${plan.repository}#${plan.pullRequest}.`);
    attention(plan.attention);
    assignments(plan.assignments);
  }
  for (const workflow of status.workflows) {
    lines.push(
      `PR ${workflow.repository}#${workflow.pullRequest} (${workflow.githubStatus ?? "unknown"}, ${workflow.state}), head ${workflow.headSha}.`,
      `  GitHub observation ${workflow.githubFreshness} (${workflow.githubObservedAt ?? "unknown"}). CI observation ${workflow.ci.freshness} (${workflow.ci.observedAt ?? "unknown"}).`,
      `  Inspect with ${workflow.inspect}.`,
    );
    for (const check of workflow.ci.requiredChecks ?? [])
      lines.push(`  Required CI ${check.name}: ${check.outcome}.`);
    if (workflow.ci.requiredChecks === null) lines.push("  Required CI configuration is unknown.");
    attention(workflow.attention);
    assignments(workflow.assignments);
  }
  if (status.standaloneAssignments.length) {
    lines.push("Standalone executions");
    assignments(status.standaloneAssignments);
  }
  return lines.join("\n");
}
