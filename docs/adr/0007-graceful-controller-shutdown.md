# ADR-0007: Drain controller coordination on shutdown

- Status: Operator-approved
- Current status: Superseded by [ADR-0008](0008-run-plans-unattended.md#crash-recovery-is-the-shutdown-path).
- Date: 2026-11-29

## Context

The controller uses one stop signal to stop scheduling and interrupt evidence collection between GitHub reads. This can leave a reconciliation incomplete or make an interrupted refresh look like a failed handoff. [ADR-0006](0006-orchestrate-through-native-tools.md) assigns independent lifetimes to native execution and controller coordination.

## Decisions

- On SIGINT or SIGTERM, close admission immediately. Close the webhook listener promptly, stop scheduling and taking queued work, and forbid new assignment reservations and launch authorization. Keep admission separate from cancellation at the drain deadline.
- Drain one complete coordination operation already in progress. Finish ordinary PR reconciliation and evidence coordination through its guarded writes and retry bookkeeping, or finish one bounded plan coordination operation. Stop discovery at the admission boundary. Keep exact-head validation, transactional observation generation and workflow version guards, operator holds, request timeouts and retry handling in force.
- At the forced deadline, cancel outstanding controller I/O and exit within the effective systemd stop timeout, with time for cleanup. Recovery starts from the last committed SQLite state, as after an abrupt crash. Completed commits survive. An incomplete operation has no cancellation-specific path to salvage partial observations, clear evidence or manufacture a retry outcome. While the operation can still complete normally, apply validated evidence using the ordinary rules.
- Let an already authorized Rex handoff settle within the budget or recover it using the original attempt evidence. Native executions continue independently. The controller neither waits for a coding assignment to finish nor sends Ctrl-C on shutdown. Explicit cancellation, including signals during standalone `agent run`, retains its semantics.
- On restart, reconcile authoritative GitHub and correlated Rex evidence before advancing affected work. A missing acknowledgement leaves an uncertain dispatch recoverable and supplies no authority to replay it. Record authoritative external merges through ordinary GitHub reconciliation regardless of controller uptime. Switchyard coordinates its own work. External participants and GitHub govern their merges.

## Consequences

GitHub and SQLite have no shared atomic commit. A recorded ready handoff describes the controller's last decision for that head and can lag GitHub, including when a crash discards an in-flight refresh. Keep that history and the ordinary exact-head review and CI requirements for offering a handoff while the PR is open.

Recording a merge in the PR workflow and completing an associated plan increment are separate decisions. Before advancing the plan, correlate the associated PR and assignment with the exact merged head and corroborate the merge through REST and GraphQL. Resolve outstanding execution and honor explicit plan holds. A preceding ready handoff is unnecessary for plan progression. [Plan 006](../plans/006-graceful-controller-shutdown.md#restart-merge-recovery) describes the current gate and the focused change.
