# Plan 007 — Unattended plan execution

When this plan is done, the operator starts a multi-increment plan and returns one to two hours later to a single plan-branch PR to review and test. They are notified only when their judgment is needed. Implements [ADR-0008](../adr/0008-run-plans-unattended.md).

## Increments

### 1. Review calibrated for simplicity

**Goal:** Review rounds converge quickly and stop adding defensive mechanism.

**Done when:**

- Reviewer instructions require every finding to state its trigger in normal operation, what the operator would observe, and whether the next reconciliation or retry recovers it.
- Adjudicator instructions make a finding nonblocking when its trigger is not normal operation or it self-recovers. They count added mechanism as correction cost and prefer fixes that remove code.
- Follow-up reviews verify fixes and look for regressions. They report new findings only if those block.
- Prompt tests cover the new instructions.

**Open questions:** Fold adjudication into the Implementer, so the Implementer fixes a finding or replies with reasons and the next review checks, and retire the Adjudicator role?

### 2. Retry instead of pause

**Goal:** Ordinary execution failures recover without the operator.

**Done when:**

- A `failed`, `unknown` or timed-out turn is retried as a fresh attempt. The retry prompt tells the agent to check for earlier partial work.
- Turns have a configurable time limit. When it expires, the turn is interrupted.
- After the retry bound is used up, the operator gets one notification, and only that workflow pauses.
- An unresolved turn on one PR or plan no longer blocks dispatch elsewhere. Placements configure their concurrency.
- Notifications cover exactly: escalated finding, exhausted allowance, exhausted retries, agent reports blocked, plan ready.

### 3. Rex runs native CLIs directly

**Goal:** The agent VM needs only Rex and the provider CLIs.

**Done when:**

- Codex turns use `codex exec` with JSON output, and Claude turns use `claude -p` with stream JSON. Both start and resume, with structured output, through Rex and locally.
- The controller parses the output file copied back from the agent VM.
- The remote executor and the `@openai/codex-sdk` dependency are removed.
- The controller keeps a repository-scoped App token fresh on the agent VM, so a two-hour turn can still push.

### 4. Plan branches

**Goal:** Increments land without the operator, who reviews one PR per plan.

**Done when:**

- `plan start OWNER/REPO docs/plans/NNN.md` creates `plan/NNN-…` from the default branch and starts increment 1.
- Increment PRs target the plan branch. Switchyard merges each one after the review gate and required CI pass on its head, then starts the next increment.
- Each increment reads its scope from the plan file on the default branch at the time it starts.
- After the last increment, Switchyard opens the plan-branch PR to the default branch and notifies the operator.
- Switchyard has no code path that merges into the default branch.

**Out of scope:** Rebasing plan branches. Merging a plan branch automatically.

**Open questions:** If the default branch moves during a plan, merge it into the plan branch before each increment, or leave it until the end?

### 5. Remove superseded mechanism

**Goal:** The controller is as small as the new decisions allow.

**Done when:**

- Graceful drain and `--closed-admission` are gone. SIGTERM exits, and restart reconciles.
- Plan revision pinning, `plan approve` and `plan direction --retry`/`--associate` are gone.
- Workflow `--abandon`, `--recover-outcome`, `--attest-quiescent` and `--replace-evidence` are gone.
- Merge corroboration uses one REST read. GraphQL code is gone.
- Operating docs describe only the remaining commands. The PR reports source and test line counts before and after.

**Open questions:** Also remove observation generations and version guards, given one controller reconciling sequentially? Start from a fresh database instead of migrating?
