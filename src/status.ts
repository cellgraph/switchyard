import type { Config } from "./config.ts";
import type { Store } from "./store.ts";

export function status(config: Config, store: Store) {
  return {
    repositories: config.repositories.map((name) => ({
      ...store.repository(name),
      openPullRequests: store.openPullRequests(name),
    })),
  };
}

export function statusText(report: ReturnType<typeof status>): string {
  const lines: string[] = [];
  for (const repo of report.repositories) {
    const swept = repo.sweptAt === null ? "never swept" : `swept ${localTime(repo.sweptAt)}`;
    lines.push(
      `${repo.repository}: ${swept}${repo.error === null ? "" : ` — failed: ${repo.error}`}`,
    );
    if (repo.rateLimit !== null) {
      const { remaining, limit, resetAt } = repo.rateLimit;
      lines.push(
        `  GitHub API: ${remaining} of ${limit} requests left until ${localTime(resetAt)}`,
      );
    }
    if (repo.openPullRequests.length === 0) lines.push("  no open PRs");
    for (const pr of repo.openPullRequests) {
      lines.push(`  #${pr.number}${pr.draft ? " (draft)" : ""} at ${pr.headSha.slice(0, 7)}`);
    }
  }
  return lines.join("\n");
}

function localTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
