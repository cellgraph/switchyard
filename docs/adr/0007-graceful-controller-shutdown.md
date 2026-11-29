# ADR-0007: Drain controller coordination on shutdown

- Status: Proposed
- Date: 2026-11-29

## Context

The controller uses one stop signal to stop scheduling and interrupt evidence collection between GitHub reads. This can leave a reconciliation incomplete or make an interrupted refresh look like a failed handoff. [ADR-0006](0006-orchestrate-through-native-tools.md) assigns independent lifetimes to native execution and controller coordination.

## Decisions

- On SIGINT or SIGTERM, close admission immediately. Close the webhook listener promptly, stop scheduling and taking queued work, and forbid new assignment reservations and launch authorization. Keep admission separate from cancellation at the drain deadline.
- Drain the one active PR reconciliation and evidence coordination operation, including its guarded writes, or one bounded plan coordination operation. End discovery at the shutdown boundary. Let validated contrary evidence revoke readiness and persist validated terminal observations, including merges, under existing generation and version guards. Cancellation alone preserves readiness. Keep exact-head checks, freshness, retry metadata, request timeouts and operator holds in force.
- Let an already authorized Rex handoff settle within the budget or recover it using original attempt evidence. Native executions continue independently and reconnect through inspection and reconciliation on restart. The controller neither waits for a coding assignment to finish nor sends Ctrl-C on shutdown. Explicit cancellation, including signals during standalone `agent run`, retains its semantics.
- Bound controller exit below the effective systemd stop timeout with time for cleanup. Forced termination leaves the last committed SQLite state for conservative reconciliation with GitHub and native evidence. GitHub and SQLite have no shared atomic commit. Uncertain dispatch stays recoverable and does not authorize replay.

## Consequences

Lifecycle policy lives at controller boundaries and at the guarded points that reserve or authorize work. Existing evidence and recovery rules still determine what can be committed. [Plan 006](../plans/006-graceful-controller-shutdown.md) defines implementation and rollout.
