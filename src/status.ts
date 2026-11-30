import type { ExecutionRecord } from "./agent-store.ts";
import { planSummary } from "./plan-command.ts";
import { currentIncrement } from "./plan-store.ts";
import type { WorkflowStore } from "./store.ts";
import { isOperatorHeld } from "./workflow.ts";

export function operationalStatus(store: WorkflowStore, now = Date.now()) {
  const observedAt = new Date(now).toISOString();
  const worker = store.workerRecord();
  const agents = store.agentExecutions();
  const executionRef = ({
    id,
    status,
    sessionId,
    remote,
    reason,
    claimedAt,
    finishedAt,
  }: ExecutionRecord) => ({
    id,
    status,
    claimedAt,
    startedAt: status === "not_started" ? null : claimedAt,
    finishedAt,
    reason,
    sessionId,
    nativeSessionId: agents.session(sessionId)?.nativeId ?? remote?.expectedNativeId ?? null,
    blockId: remote?.blockId ?? remote?.acknowledgedBlockId ?? null,
    inspect: `agent status ${id}`,
  });
  const executions = Map.groupBy(agents.active(), ({ assignmentId }) => assignmentId);
  const refs = (assignmentId: string) => {
    const active = executions.get(assignmentId) ?? [];
    executions.delete(assignmentId);
    return active.map(executionRef);
  };
  const pr = store.prWorkflows();
  const planRecords = store.plans().list();
  const relevantPlans = planRecords.filter(
    (plan) =>
      plan.state !== "completed" ||
      plan.increments.some((item) => item.assignments.some(({ id }) => executions.has(id))),
  );
  const linkedPrs = new Set(
    relevantPlans.flatMap((plan) => {
      const summary = planSummary(store, plan);
      return summary.workflowId ? [summary.workflowId] : [];
    }),
  );
  const workflows = store.listWorkflows().flatMap((workflow) => {
    const { id, identity, state, headSha } = workflow;
    const { githubObservedAt, ci } = store.workflowObservation(id);
    const requiredChecks = ci ? ci.requiredChecks : workflow.requiredChecks;
    const checks = ci?.checks ?? workflow.checks;
    const ciUnavailable = ci?.observedAt === null;
    const inspect = `workflow inspect ${identity.repository}#${identity.pullRequest}`;
    const recordedAttention = pr.attention(id);
    const assignments = pr.list(id);
    const relevant =
      linkedPrs.has(id) ||
      recordedAttention ||
      isOperatorHeld(workflow) ||
      (workflow.githubStatus !== "merged" && workflow.githubStatus !== "closed") ||
      assignments.some(({ id }) => executions.has(id));
    if (!relevant) return [];
    const review = store
      .reviews()
      .list(id, headSha)
      .findLast(
        ({ id, outcome }) =>
          outcome !== "incomplete" &&
          assignments.some(
            (assignment) => assignment.id === id && assignment.proof && !assignment.superseded,
          ),
      );
    return [
      {
        id,
        ...identity,
        state,
        githubStatus: workflow.githubStatus ?? null,
        headSha,
        inspect,
        githubObservedAt,
        review: review
          ? {
              headSha,
              outcome: review.outcome,
              githubReviewId: review.githubReviewId,
              submittedAt: review.completedAt,
            }
          : null,
        allowances: pr.allowances(id),
        ci: {
          headSha,
          observedAt: ci?.observedAt ?? null,
          state: ciUnavailable ? "unavailable" : ci ? "observed" : "unrecorded",
          requiredChecks:
            requiredChecks?.map((name) => ({
              name,
              outcome:
                checks.find((check) => check.name === name && check.sha === headSha)?.outcome ??
                (ciUnavailable ? "unavailable" : "missing"),
            })) ?? null,
        },
        attention:
          recordedAttention ??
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
        assignments: assignments.flatMap((assignment) => {
          const active = refs(assignment.id);
          const current =
            !assignment.superseded && !assignment.proof && assignment.headSha === headSha;
          const execution = current && agents.get(assignment.executionId);
          if (
            !active.length &&
            execution &&
            (execution.status === "not_started" ||
              (execution.status === "failed" && recordedAttention))
          )
            active.push(executionRef(execution));
          return active.length || current
            ? [
                {
                  id: assignment.id,
                  role: assignment.input.role,
                  headSha: assignment.headSha,
                  executionId: assignment.executionId,
                  executions: active,
                },
              ]
            : [];
        }),
      },
    ];
  });
  const plans = relevantPlans.map((plan) => {
    const increment = currentIncrement(plan);
    return {
      ...planSummary(store, plan),
      completedIncrements: plan.increments.filter(({ merge }) => merge !== null).length,
      inspect: `plan inspect ${plan.id}`,
      assignments: plan.increments.flatMap((item) =>
        item.assignments.flatMap((assignment) => {
          const active = refs(assignment.id);
          const current = item === increment && assignment === item.assignments.at(-1);
          const lastId = assignment.executionIds.at(-1);
          const execution = current && lastId && agents.get(lastId);
          if (
            !active.length &&
            execution &&
            (execution.status === "not_started" ||
              (execution.status === "failed" && plan.attention))
          )
            active.push(executionRef(execution));
          return active.length || (current && !assignment.claim)
            ? [
                {
                  id: assignment.id,
                  role: "implementer",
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
    outbox: delivery,
    reconciliation: {
      startedAt: worker?.startedAt ?? null,
      lastCompletedAt: worker?.lastPassFinishedAt ?? null,
      lastOutcome:
        worker?.lastPassSucceeded === true
          ? "succeeded"
          : worker?.lastPassSucceeded === false
            ? "unsuccessful"
            : null,
      lastSuccessfulFullSweepAt: worker?.lastSuccessfulFullSweepAt ?? null,
    },
  };
}

export function statusText(status: ReturnType<typeof operationalStatus>) {
  const lines = [`Switchyard status at ${status.observedAt}`];
  const { reconciliation, outbox } = status;
  lines.push(
    `Controller started ${reconciliation.startedAt ?? "unknown"}. Last completed reconciliation ${reconciliation.lastCompletedAt ?? "unknown"} (${reconciliation.lastOutcome ?? "unknown"}).`,
    `Last successful full reconciliation ${reconciliation.lastSuccessfulFullSweepAt ?? "unknown"}.`,
    `Notifications pending ${outbox.backlog.pending}, oldest ${outbox.backlog.oldestPending ? `#${outbox.backlog.oldestPending.id} observed ${outbox.backlog.oldestPending.observedAt}` : "none"}, failed ${outbox.failed}.`,
  );
  if (outbox.lastDelivery)
    lines.push(
      `Last delivery #${outbox.lastDelivery.id} at ${outbox.lastDelivery.deliveredAt}, message ${outbox.lastDelivery.messageId ?? "unknown"}.`,
    );
  if (outbox.latestError) {
    const { id, failure, attempts, at, failedAt, retryAt } = outbox.latestError;
    lines.push(
      `Latest delivery error #${id} at ${at}: ${failure}, attempts ${attempts}${
        failedAt
          ? ", terminal"
          : retryAt === null
            ? ""
            : `, retry at ${new Date(Number(retryAt)).toISOString()}`
      }.`,
    );
  }
  const attention = (
    entry: { reason: string | null; action: string; references: string[] } | null,
  ) => {
    if (entry)
      lines.push(
        `  Attention: ${entry.reason}\n  Action: ${entry.action}\n  References: ${entry.references.join(", ")}`,
      );
  };
  const assignments = (
    items: {
      id: string;
      role?: string;
      executions: ReturnType<
        typeof operationalStatus
      >["standaloneAssignments"][number]["executions"];
    }[],
  ) => {
    for (const assignment of items) {
      lines.push(`  Assignment ${assignment.id} (${assignment.role ?? "standalone"})`);
      for (const execution of assignment.executions)
        lines.push(
          `    Execution ${execution.id} (${execution.status}), ${execution.startedAt ? `started ${execution.startedAt}` : `claimed ${execution.claimedAt}`}${execution.finishedAt ? `, outcome recorded ${execution.finishedAt}` : ""}. Session ${execution.sessionId}${execution.nativeSessionId ? `, native ${execution.nativeSessionId}` : ""}${execution.blockId ? `, Rex block ${execution.blockId}` : ""}.`,
          `    ${execution.reason ? `${execution.reason} ` : ""}Inspect with ${execution.inspect}.`,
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
      `  GitHub observation ${workflow.githubObservedAt ?? "unknown"}. CI observation ${workflow.ci.observedAt ?? workflow.ci.state}.`,
      `  Inspect with ${workflow.inspect}.`,
    );
    const { review, allowances } = workflow;
    lines.push(
      review
        ? `  Exact-head review #${review.githubReviewId} (${review.outcome}), submitted ${review.submittedAt}.`
        : "  Exact-head review evidence missing.",
      `  Allowances used or reserved: reviews ${allowances.reviews.reservedOrUsed}/${allowances.reviews.authorized}, revisions ${allowances.revisions.reservedOrUsed}/${allowances.revisions.authorized}.`,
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
