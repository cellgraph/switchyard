import type { WorkerRecord } from "./store.ts";

export const senderPollMs = 5_000;
export const senderStaleMs = 30_000;

export function reconciliationGrace(intervalMs = 0) {
  return Math.max(120_000, intervalMs * 3);
}

export function controllerHealth(worker: WorkerRecord | null, now: number) {
  if (!worker) return { state: "missing" as const, staleOnset: null, unavailableOnset: null };
  const grace = reconciliationGrace(worker.reconcileIntervalMs);
  const progress =
    worker.stoppedAt ?? worker.stoppingAt ?? worker.lastPassFinishedAt ?? worker.startedAt;
  const deadline = Date.parse(progress) + grace;
  const staleOnset = now >= deadline ? deadline : null;
  const since = worker.fullSweepUnavailableSince
    ? Date.parse(worker.fullSweepUnavailableSince)
    : null;
  const unavailableOnset = since !== null && now >= since + grace ? since : null;
  const inGrace =
    worker.stoppedAt ||
    worker.stoppingAt ||
    (!worker.lastPassFinishedAt && now < Date.parse(worker.startedAt) + grace);
  return {
    state: staleOnset ? "stale" : inGrace ? "grace" : unavailableOnset ? "unavailable" : "current",
    staleOnset,
    unavailableOnset: inGrace || staleOnset ? null : unavailableOnset,
  } as const;
}
