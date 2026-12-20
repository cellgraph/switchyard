# Switchyard project context

This document records current product direction and scope. Architecture rationale belongs in numbered records under `docs/adr/`. Implementation work belongs in numbered plans under `docs/plans/`.

**Operator:** the person who runs Switchyard, owns plan requirements and decisions, and merges to the default branch.

**Dispatcher:** the Switchyard service, which sweeps repositories, records state and starts turns, and the VM it runs on, the dispatcher VM.

**Engineer:** a coding CLI, such as Claude Code, Codex or OpenCode, that takes a turn as Reviewer or Implementer, and the VM it runs on, the engineer VM.

**Environment:** a named engineer VM that turns run on, with its own turn limit. Each engineer runs in one.

**Chief:** the coding assistant that the operator names as chief in an interactive session. It prepares and hands off work, as [Issue runs](#issue-runs) describes.

ADRs in `docs/adr/` and plans 001–011 predate these names and use older words for all three.

## Vision

Switchyard is a software development orchestrator. It reviews and revises PRs. It runs an issue, for work that fits one PR, to a PR that's ready for the operator to merge. It runs multi-increment implementation plans unattended on a plan branch, and hands the operator one PR to review and test.

## PR workflow

In an enabled repository, Switchyard works on its own plans' increment PRs and plan PRs, and on other same-repository PRs with the `switchyard` label: those the operator opts in, and those its issue runs open. Other PRs, such as Dependabot's or the operator's own, get no turns. Drafts wait until ready. Closing the PR or removing its label ends its workflow.

An engineer reviews each new head as the Reviewer. As the Implementer, an engineer fixes blocking findings or replies with reasons, and fixes failed checks. Engineers publish reviews and replies on GitHub and do all implementation, validation, commits and pushes. A PR is ready when the latest engineer review of its head is clean and no check on that head failed. Review and revision are bounded. Switchyard merges increment PRs into plan branches and never merges into the default branch.

## Issue runs

The operator, or their chief, starts a run for an open issue whose description has a Goal and Done-when checks, written like a plan increment. An Implementer opens a PR against the default branch that carries the `switchyard` label and closes the issue when merged. From there it's a labeled PR in the PR workflow, held to the issue's Goal and Done-when checks. Issue comments aren't requirements. A blocked run pauses until the operator continues it. Closing the issue before its PR is open ends the run.

The chief prepares and starts issues and plans, monitors them, tests the result and reports to the operator. It hands code changes to Switchyard by default, and writes code itself only when the operator instructs or approves it. The operator agrees to the Goal and Done-when checks first. The [operating guide](docs/guide.md#handing-off-code-changes) says how.

## Delegation

Within a turn, an engineer may use its provider's native subagents. An engineer doesn't start other engineers itself, such as by running `codex`, `claude` or `opencode` from the shell. Independent reviews and specialist work are separate Switchyard assignments.

## Engineering principles

- Prefer the simplest solution that satisfies a demonstrated orchestration requirement. Use native tools and concrete software development workflows.
- Keep transitions deterministic and observable. Persist workflow state and turns. Keep review content on GitHub.
- Reconcile from GitHub on startup and periodic sweeps through one path.
- Retry failed or uncertain turns within workflow limits. Duplicate engineer work is acceptable. Notify the operator only when their judgment is needed.
- Give engineers and their VM responsibility for worktrees and source changes. Give the operator responsibility for VMs, provider logins and billing.

## Deployment direction

A persistent TypeScript and Node.js dispatcher runs on a VM with SQLite. Engineers run the native Codex, Claude Code and OpenCode CLIs on a separate engineer VM through Rex. The engineer VM is the sandbox and holds no dispatcher secrets. Scripts in this repository deploy and provision fresh VMs. Switchyard is developed as an independent open source project: it knows nothing about any particular deployment. An operator's environment, its values and its deploy automation live outside this repository and consume Switchyard's releases.

[ADR-0008](docs/adr/0008-run-plans-unattended.md) and [ADR-0009](docs/adr/0009-dispatcher-writes-and-repository-rules.md) record the current decisions. The [architecture overview](docs/architecture.md) describes the current implementation.

## Repository conventions

- Shared instructions for every provider's CLI are in `AGENTS.md`. `CLAUDE.md` is a compatibility pointer.
- Record product context in `CONTEXT.md`, decisions in sequential `docs/adr/NNNN-*.md` records and implementation plans in sequential `docs/plans/NNN-*.md` files. A new ADR supersedes an earlier one instead of editing it. Write plans with the [planning guide](docs/planning.md).
- Use semantic commits and branches. Send changes to `main` through a PR.
- CI checks formatting, linting, types and tests. Implementation PRs receive independent engineer review and passing required CI before merge.
- Keep pull requests required for merge. Repository-owner approval is optional by default.
- Dependabot updates npm dependencies and GitHub Actions.

## Outside current scope

Automatic merge into the default branch, broader workflow implementation, a generic workflow engine, a workflow definition language, a plugin framework, dynamic scheduling, ephemeral execution environments, multitenant execution and a hosted product UI are outside current scope.
