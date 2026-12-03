import type { OpenPullRequest } from "./github.ts";

export type TrackedPullRequest = { number: number; headSha: string; draft: boolean };

export type Change =
  { kind: "track"; pullRequest: TrackedPullRequest } | { kind: "close"; number: number };

/**
 * Compare the open PRs Switchyard tracks with GitHub's open list for one repository.
 * PRs from other repositories are never tracked. A tracked PR missing from the list is no longer open.
 */
export function reconcile(tracked: TrackedPullRequest[], open: OpenPullRequest[]): Change[] {
  const eligible = new Map(
    open.filter((pr) => pr.sameRepository).map((pr) => [pr.number, pr] as const),
  );
  const changes: Change[] = [];
  for (const pr of tracked) {
    if (!eligible.has(pr.number)) changes.push({ kind: "close", number: pr.number });
  }
  const known = new Map(tracked.map((pr) => [pr.number, pr] as const));
  for (const pr of eligible.values()) {
    const before = known.get(pr.number);
    if (before?.headSha === pr.headSha && before.draft === pr.draft) continue;
    changes.push({
      kind: "track",
      pullRequest: { number: pr.number, headSha: pr.headSha, draft: pr.draft },
    });
  }
  return changes;
}
