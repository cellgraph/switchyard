# Workflow state and recovery

Phase B2 records GitHub lifecycle and eligibility separately from workflow state. A workflow keeps its repository and PR identity through head changes, draft transitions, closure and reopen.

| State             | Meaning                                                                                              |
| ----------------- | ---------------------------------------------------------------------------------------------------- |
| `awaiting_review` | The PR is open, non-draft and from its base repository. It can receive current-head CI observations. |
| `escalated`       | A durable operator hold records a reason that requires inspection.                                   |
| `stopped`         | GitHub reported a draft, fork, closure or merge, or the operator recorded a stop reason.             |

The `githubStatus` field reports `eligible`, `draft`, `fork`, `closed` or `merged`. A PR that becomes eligible again can resume observation under its existing workflow ID. Explicit operator stops and escalations retain their reason through later GitHub observations. Held workflows can record lifecycle and head changes while remaining inactive.

Transitions record their reason and head SHA. Head changes, eligibility loss and holds clear current CI evidence. An individual PR read establishes the head for evidence collection. A final PR read confirms lifecycle, eligibility and the head before reconciliation applies checks or activates a workflow. SQLite observation generations prevent older observations from overwriting newer ones, including overlapping observations of the same head. Historical check snapshots and exact-head review references remain inspectable after the current evidence changes.

Phase B2 observes current state and evidence. Review corroboration, autonomous assignments and handoff policy arrive in Phase D. See the [review evidence guide](reviews.md) and [Plan 003](plans/003-architectural-simplification.md).

## SQLite baseline

Point `SWITCHYARD_DB_PATH` at an unused or empty file. The store uses application ID `SWYD` and schema version 25. Opening a schema 22, 23 or 24 database adds an empty notification outbox without replaying existing readiness, attention or completion. Opening a Phase D schema 22 database adds the approved-plan tables. Upgrading either schema 22 or 23 also adds the optional session reasoning effort in the same transaction and preserves existing records. It rejects incompatible and foreign databases before persistent modification. Archive the previous database and keep it alongside the prior service release for rollback. See the [cutover procedure](autonomous-pr-workflow.md#cutover-and-rollback).

SQLite retains workflow identity and history, check snapshots, GitHub observation generations and retry state, review metadata, and native session and execution records. The delivery inbox and replay state were removed. Startup and periodic sweeps recover missed notifications by reading current GitHub state. On restart, live local owners retain their claims. Local claims with lost owners become unknown. For Rex attempts, the controller retrieves the recorded attempt's files and observes the correlated block when available. A valid final file can resolve a held attempt. Missing or conflicting evidence keeps the assignment and session held. See [execution recovery](agent-sessions.md#recovery).

## Autonomous assignment state

`ready` records corroborated exact-head review evidence and passing configured CI. A head change or loss of qualifying evidence clears readiness. GitHub lifecycle and explicit operator holds are recorded independently.

The PR workflow records reserved assignments before dispatch, then uses the existing execution claims. Counts derive from durable reservations, executions and operator grants. Known non-execution preserves the slot for retry. Claims store only normalized publication references. Review and adjudication hashes detect subsequent edits. Attention records capture the reason, references and operator action needed. See the [workflow commands](autonomous-pr-workflow.md#inspect-and-direct-a-workflow).

## Approved plans

An approved-plan record stores the repository, exact commit and blob SHA, approved increment scopes, and operator history. Each increment keeps its assignment and execution references, corroborated PR, and observed merge. SQLite permits one running or attention-held plan per repository and one increment per associated PR. The plan reuses Phase D's current-head readiness and GitHub lifecycle observations before advancing. See the [approved-plan operating guide](approved-plan-workflow.md).

## Notification outbox

The outbox records new exact-head handoffs, operator attention and final plan completion in the same transaction as their source transitions. A plan-linked PR produces one event even when its handoff or attention also appears in plan inspection. PR events use the workflow transition as the episode reference. Plan events use the plan version. The payload captures the head, plan increment and assignment references where applicable.

When the source is resolved or superseded, pending events are retired. A plan hold suppresses pending PR acceptance even before PR reconciliation, so the stored handoff can still be used by the existing deployment checkpoint. A sweep while the plan is held can revoke the stored handoff while preserving its notification episode. After resume, successful corroboration makes the original unsent event deliverable again. A head change, loss of eligibility or failed handoff evidence ends that episode. Delivery acknowledgment preserves the delivery timestamp and leaves workflow and plan attention visible. This increment stores events locally in SQLite.
