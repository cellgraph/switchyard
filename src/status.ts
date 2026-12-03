import type { Config } from "./config.ts";
import type { Store } from "./store.ts";

export function status(config: Config, store: Store) {
  const running = store.runningTurns();
  return {
    rateLimit: store.rateLimit(),
    repositories: config.repositories.map((name) => ({
      ...store.repository(name),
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
  for (const repo of report.repositories) {
    const swept = repo.sweptAt === null ? "never swept" : `swept ${localTime(repo.sweptAt)}`;
    lines.push(
      `${repo.repository}: ${swept}${repo.error === null ? "" : ` — failed: ${repo.error}`}`,
    );
    if (repo.workflows.length === 0) lines.push("  no open PRs");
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
