# Plan 011 — Issue runs

When this plan is done, the operator's agent can hand a prepared GitHub issue to Switchyard and get back a reviewed PR that's ready for the operator to merge. This is for work that fits one PR, where a plan is too much.

## Increments

### 1. Run an issue

**Goal:** One command turns an issue into a PR that goes through the same review and revision as a labeled PR.

**Done when:**

- `switchyard issue start OWNER/REPO#N` starts a run for an open issue whose body has a Goal and Done-when checks, written like a plan increment. Otherwise it refuses and says what's missing.
- An Implementer opens a PR against the default branch that carries the `switchyard` label and closes the issue when merged. From there it's an ordinary labeled PR, which the operator merges.
- The Implementer and the Reviewer hold the PR to the issue's Goal and Done-when checks. Issue comments aren't requirements.
- `status` shows the run until its PR is open.
- A failed turn is retried. A blocked run pauses, notifies the operator and gives the reason in `status`. Running `issue start` again continues it.
- Closing the issue before its PR is open ends the run.

**Out of scope:** Starting runs from issue labels or comments. Several issues in one run, or dependencies between issues.

### 2. Coordinator guidance

**Goal:** An agent working for the operator prepares and hands off code changes instead of writing them.

**Done when:**

- `switchyard guide` covers the issue commands, states and pauses, and says when to use an issue run and when to use a plan.
- The guide tells the coordinating agent how to prepare an issue: an Implementer can finish it without asking a question, and the operator has agreed to its Goal and Done-when checks.
- The guide tells the coordinating agent to leave code changes to Switchyard's agents, except when Switchyard can't run them.
- `CONTEXT.md` and the architecture overview describe issue runs alongside labeled PRs and plans.
- The smoke test takes an issue in the fixture repository to a ready PR.

**Out of scope:** Enforcing the handoff in code. A coordinator role that Switchyard runs itself ([#74](https://github.com/cellgraph/switchyard/issues/74)).
