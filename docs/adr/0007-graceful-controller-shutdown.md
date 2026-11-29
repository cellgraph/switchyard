# ADR-0007: Drain controller coordination on shutdown

- Status: Operator-approved shutdown semantics
- Date: 2026-11-29

## Context

The controller uses one stop signal to stop scheduling and interrupt evidence collection between GitHub reads. This can leave a reconciliation incomplete or make an interrupted refresh look like a failed handoff. [ADR-0006](0006-orchestrate-through-native-tools.md) assigns independent lifetimes to native execution and controller coordination.

## Decisions

- On SIGINT or SIGTERM, close admission immediately. Close the webhook listener promptly, stop scheduling and taking queued work, and forbid new assignment reservations and launch authorization. Keep admission separate from cancellation at the drain deadline.
- Drain one complete coordination operation already in progress. Finish ordinary PR reconciliation and evidence coordination through its guarded writes and retry bookkeeping, or finish one bounded plan coordination operation. Stop discovery at the admission boundary. Keep exact-head validation, transactional observation generation and workflow version guards, operator holds, request timeouts and retry handling in force.
- At the forced deadline, cancel outstanding controller I/O and exit within the effective systemd stop timeout, with time for cleanup. Recovery starts from the last committed SQLite state, as after an abrupt crash. Completed commits survive. An incomplete operation has no cancellation-specific path to salvage partial observations, clear evidence or manufacture a retry outcome. While the operation can still complete normally, apply validated evidence using the ordinary rules.
- Let an already authorized Rex handoff settle within the budget or recover it using the original attempt evidence. Native executions continue independently. The controller neither waits for a coding assignment to finish nor sends Ctrl-C on shutdown. Explicit cancellation, including signals during standalone `agent run`, retains its semantics.
- On restart, reconcile authoritative GitHub and correlated Rex evidence before advancing affected work. A missing acknowledgement leaves an uncertain dispatch recoverable and supplies no authority to replay it. Keep the durable exact-head handoff, REST and GraphQL merge corroboration, and execution recovery gates for terminal plan progression.

## Consequences

GitHub and SQLite have no shared atomic commit. The last durable handoff can lag GitHub during downtime, including when a crash discards an in-flight contrary observation. Merge corroboration establishes the merge and its head. The stored handoff establishes what the controller previously committed for that head. Neither establishes continuous readiness through an unobserved interval. [Plan 006](../plans/006-graceful-controller-shutdown.md#restart-merge-recovery) records the recovery assessment and the open operator policy decision.
