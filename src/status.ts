import type { Config } from "./config.ts";
import type { Store } from "./store.ts";

/** The agent VM's free disk, or why it couldn't be measured. */
export type AgentDisk = { freeBytes: number } | { error: string };

export function status(config: Config, store: Store, agentDisk: AgentDisk) {
  const running = store.runningTurns();
  return {
    rateLimit: store.rateLimit(),
    agentDisk,
    retentionDays: config.retentionDays,
    housekeeping: store.housekeeping(),
    repositories: config.repositories.map((name) => ({
      ...store.repository(name),
      plans: store.plans(name).map((plan) => ({
        path: plan.path,
        branch: plan.branch,
        increment: plan.increment,
        incrementPr: plan.incrementPr,
        pr: plan.pr,
        state: plan.state,
        notice: plan.notice,
        notifiedAt: plan.notifiedAt,
        turns: store
          .planTurns(plan)
          .map(({ id, role, reason, attempt, state, outcome, error }) => ({
            id,
            role,
            reason,
            attempt,
            state,
            outcome,
            error,
          })),
      })),
      workflows: store.workflows(name).map((workflow) => ({
        number: workflow.number,
        url: workflow.url,
        headSha: workflow.headSha,
        draft: workflow.draft,
        state: workflow.state,
        pause: workflow.pause,
        turns: store
          .turns(workflow)
          .map(({ id, role, reason, attempt, headSha, state, outcome, error }) => ({
            id,
            role,
            reason,
            attempt,
            headSha,
            state,
            outcome,
            error,
          })),
        running: running
          .filter((turn) => turn.repository === name && turn.number === workflow.number)
          .map(({ id, session }) => ({ id, session })),
      })),
    })),
  };
}

export function statusText(report: ReturnType<typeof status>): string {
  const lines: string[] = [];
  if (report.rateLimit !== null) {
    const { remaining, limit, resetAt } = report.rateLimit;
    lines.push(`GitHub API: ${remaining} of ${limit} requests left until ${localTime(resetAt)}`);
  }
  lines.push(
    "freeBytes" in report.agentDisk
      ? `Agent VM: ${(report.agentDisk.freeBytes / 1024 ** 3).toFixed(1)} GiB free`
      : `Agent VM: free disk unknown: ${report.agentDisk.error}`,
  );
  const housekeeping = report.housekeeping;
  const removed =
    housekeeping?.ranAt == null
      ? "not run yet"
      : `${localTime(housekeeping.ranAt)} removed ${housekeeping.directories} turn directories ` +
        `and ${housekeeping.sessionRecords} session records`;
  lines.push(
    `Retention (${report.retentionDays} days): ${removed}` +
      (housekeeping?.error == null
        ? ""
        : ` — failed ${localTime(housekeeping.failedAt!)}: ${housekeeping.error}`),
  );
  for (const repo of report.repositories) {
    const swept = repo.sweptAt === null ? "never swept" : `swept ${localTime(repo.sweptAt)}`;
    lines.push(
      `${repo.repository}: ${swept}${repo.error === null ? "" : ` — failed: ${repo.error}`}`,
    );
    for (const plan of repo.plans) {
      const pr =
        plan.pr !== null
          ? `, #${plan.pr.number}`
          : plan.incrementPr !== null
            ? `, #${plan.incrementPr}`
            : "";
      lines.push(`  plan ${plan.path} on ${plan.branch}: ${plan.state}${pr}`);
      const last = plan.turns.at(-1);
      if (last?.error) lines.push(`    last turn: ${last.error}`);
    }
    if (repo.workflows.length === 0) lines.push("  no PRs to work on");
    for (const workflow of repo.workflows) {
      const turns = workflow.turns.length === 0 ? "" : `, ${workflow.turns.length} turns`;
      lines.push(
        `  #${workflow.number}${workflow.draft ? " (draft)" : ""} at ${workflow.headSha.slice(0, 7)}: ${workflow.state}${turns}`,
      );
      const last = workflow.turns.at(-1);
      if (last?.error) lines.push(`    last turn: ${last.error}`);
    }
  }
  return lines.join("\n");
}

function localTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
