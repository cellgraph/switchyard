import type { Config } from "./config.ts";
import { listOpenPullRequests } from "./github.ts";
import { reconcile } from "./reconcile.ts";
import type { Store } from "./store.ts";

/** Reconcile every enabled repository once. A failing repository doesn't stop the others. */
export async function sweep(config: Config, store: Store) {
  for (const repository of config.repositories) {
    try {
      const listing = await listOpenPullRequests(
        config.githubApiUrl,
        repository,
        store.etag(repository),
      );
      if (!listing.changed) {
        store.recordSweep(repository, listing.rateLimit);
        continue;
      }
      const changes = reconcile(store.openPullRequests(repository), listing.pullRequests);
      store.recordSweep(repository, listing.rateLimit, { etag: listing.etag, changes });
      if (changes.length > 0) log({ event: "reconciled", repository, changes });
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
