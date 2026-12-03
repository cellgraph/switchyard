import type { Config } from "./config.ts";
import { listOpenPullRequests } from "./github.ts";
import type { Store } from "./store.ts";

/** Reconcile every enabled repository once. A failing repository doesn't stop the others. */
export async function sweep(config: Config, store: Store) {
  for (const repository of config.repositories) {
    try {
      const { pullRequests, rateLimit } = await listOpenPullRequests(
        config.githubApiUrl,
        repository,
      );
      // PRs from forks aren't eligible for the workflow.
      const eligible = pullRequests
        .filter((pr) => pr.sameRepository)
        .map(({ number, headSha, draft }) => ({ number, headSha, draft }));
      store.recordSweep(repository, eligible, rateLimit);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      store.recordError(repository, message);
      log({ event: "sweep_failed", repository, error: message });
    }
  }
}

export function log(entry: Record<string, unknown>) {
  console.log(JSON.stringify({ time: new Date().toISOString(), ...entry }));
}
