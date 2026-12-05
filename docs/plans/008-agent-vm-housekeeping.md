# Plan 008 — Agent VM housekeeping

When this plan is done, the agent VM stays within its disk without operator cleanup, and agents know when to use native subagents versus Switchyard assignments. It is also the first plan run unattended by the rewritten controller. Covers [#64](https://github.com/cellgraph/switchyard/issues/64) and [#66](https://github.com/cellgraph/switchyard/issues/66).

## Increments

### 1. Clone cleanup

**Goal:** Finished turns don't leave clones behind, and no turn starts in another turn's directory.

**Done when:**

- Each turn's directory on the agent VM has a name that includes the repository's name and that no earlier turn used, even after the controller's database is rebuilt.
- The turn prompts tell agents to clone inside the turn's directory.
- When a turn ends, the clones in its directory are removed. The prompt, output and error files stay.
- `status` shows free disk space on the agent VM.

### 2. Session and output retention

**Goal:** Provider sessions and saved turn output don't grow without bound.

**Done when:**

- Turn directories and provider session records older than a configurable retention period are removed, except those of running turns.
- Removal runs without the operator and is reported in `status`.
- A notification is sent when free disk on the agent VM falls below a configurable threshold.

### 3. Delegation guidance

**Goal:** Agents use native subagents for help within a turn, and don't start other agents themselves.

**Done when:**

- Role instructions say agents may use their provider's native subagents.
- Role instructions say agents must not run `codex` or `claude` from the shell. Independent reviews and specialist work are separate Switchyard assignments.
- `CONTEXT.md` describes the boundary in one short section.

**Out of scope:** Agent-requested assignments ([#67](https://github.com/cellgraph/switchyard/issues/67)).
