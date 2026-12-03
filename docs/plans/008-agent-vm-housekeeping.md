# Plan 008 — Agent VM housekeeping

When this plan is done, the agent VM stays within its disk without operator cleanup, and agents know when to use native subagents versus Switchyard assignments. It is also the first plan run unattended by the rewritten controller. Covers [#64](https://github.com/cellgraph/switchyard/issues/64) and [#66](https://github.com/cellgraph/switchyard/issues/66).

## Increments

### 1. Worktree cleanup

**Goal:** Finished work doesn't leave worktrees behind.

**Done when:**

- When a workflow's PR is merged or closed, its worktrees on the agent VM are removed.
- Worktrees of open PRs and running turns are never removed.
- `status` shows free disk space on the agent VM.

### 2. Session and output retention

**Goal:** Provider sessions and saved turn output don't grow without bound.

**Done when:**

- Provider session records and saved turn output older than a configurable retention period are removed, except those of open workflows.
- Removal runs without the operator and is reported in `status`.
- A notification is sent when free disk on the agent VM falls below a configurable threshold.

### 3. Delegation guidance

**Goal:** Agents use native subagents for help within a turn, and don't start other agents themselves.

**Done when:**

- Role instructions say agents may use their provider's native subagents.
- Role instructions say agents must not run `codex` or `claude` from the shell. Independent reviews and specialist work are separate Switchyard assignments.
- `CONTEXT.md` describes the boundary in one short section.

**Out of scope:** Agent-requested assignments ([#67](https://github.com/cellgraph/switchyard/issues/67)).
