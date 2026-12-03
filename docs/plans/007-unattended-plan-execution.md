# Plan 007 — Unattended plan execution

When this plan is done, the operator starts a multi-increment plan and returns one to two hours later to a single plan-branch PR to review and test. They are notified only when their judgment is needed. Implements [ADR-0008](../adr/0008-run-plans-unattended.md).

This plan is a rewrite of the controller, done outside Switchyard with the controller stopped. Increments land on `plan/007-unattended-plan-execution`, and one PR goes to `main` at the end. The rewrite keeps TypeScript and starts from a fresh database.

## Increments

### 1. Foundation and deterministic deployment

**Goal:** A minimal controller can be deployed to fresh VMs by script, with no manual steps.

**Done when:**

- The repository uses pnpm with a shared store, and TypeScript 7.
- The controller starts, reconciles enabled repositories from GitHub over REST, and reports `status`.
- A script in this repository deploys a given commit to the controller VM. Another provisions an agent VM with Rex and pinned provider CLIs. Both work on a fresh Ubuntu VM with systemd, and contain nothing specific to exe.dev.
- `switchyard-infra` holds everything specific to the operator's environment: a script that creates the VMs and their exe.dev integrations, plus hostnames and configuration values.
- Running the infra script, then the deploy and provisioning scripts, produces a working controller and agent VM.
- With ten open PRs, a day of operation stays well under the GitHub API rate limit.
- Agents on the agent VM can clone, push, open PRs, post reviews and read checks through the exe.dev GitHub integration. The controller reads GitHub through a read-only integration.
- Code in this repository doesn't depend on exe.dev. The GitHub API base URL and the notification endpoint are configuration, and hostnames appear only in `switchyard-infra`.
- A ruleset prevents apps from updating `main`.
- A fixture repository exists, and a smoke test checks reconciliation and `status` against it. Tests follow the [testing guide](../testing.md).

**Out of scope:** Porting old code that a Done-when check doesn't need.

### 2. PR workflow

**Goal:** A PR goes through review and revision to a ready head without the operator, unless judgment is needed.

**Done when:**

- Codex and Claude turns run through Rex as `codex exec` or `claude -p` with JSON output, and the controller parses the output file.
- The Reviewer reports findings with trigger, observed effect and recovery, per the [review guidance](../reviews.md). The Implementer fixes findings or replies with reasons. There is no Adjudicator.
- A failed, unknown or timed-out turn is retried as a fresh attempt, with a prompt to check for earlier partial work. Turns have a configurable time limit.
- Completed Rex blocks are closed. A hundred consecutive turns don't exhaust Rex.
- Notifications go to the operator's exe.dev app through the `notify` integration and cover exactly: escalated finding, exhausted allowance, exhausted retries, agent reports blocked, plan ready. Only the affected workflow pauses. Messages show the local time, what happened and a PR link, and omit IDs and SHAs, as in [#57](https://github.com/cellgraph/switchyard/issues/57).

### 3. Plan branches

**Goal:** A plan runs to a single PR without the operator.

**Done when:**

- `plan start OWNER/REPO docs/plans/NNN.md` creates `plan/NNN-…` from the default branch and starts increment 1.
- Increment PRs target the plan branch. Switchyard merges each one after review and required CI pass on its head, then starts the next increment.
- Each increment reads its scope from the plan file on the default branch when it starts.
- After the last increment, Switchyard opens the plan-branch PR to the default branch and notifies the operator.
- Switchyard has no code path that merges into the default branch.
- The smoke test runs a two-increment plan in the fixture repository to a plan-branch PR.

**Out of scope:** Merging the default branch into a plan branch during the plan. Rebasing plan branches.

**Open question:** What "required CI" means for an increment PR. Increment 2 treats a head as passing CI when it has at least one check run and all of them passed, because plan branches have no ruleset. The operator intends to add a ruleset that matches all plan branches and to leave rule enforcement to GitHub. Should Switchyard then read the required checks from the branch's rules, or stop judging CI and let GitHub refuse a merge that breaks the rules?

### 4. Cutover

**Goal:** The new controller runs Switchyard's own development, and nothing from the old system remains.

**Done when:**

- The App's private keys are deleted, and the webhook secret and provider logins are rotated. The Telegram bot is revoked. Neither VM holds a GitHub credential.
- The old controller and agent VMs are deleted.
- Operating docs describe only the new commands.
- The smoke test passes against the production VMs.
- Plan 008 runs unattended through the new controller to a plan-branch PR.
