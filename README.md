# Switchyard

Switchyard runs coding CLIs, as engineers, through a software change on GitHub. You give it a plan, or an issue for work that fits one PR. Engineers implement a plan one increment at a time on a plan branch, review each other's work and fix what the reviews find. When the work is done, you get one PR to test and merge.

The goal is to run a plan of several increments for an hour or two without the operator, and to ask for the operator only when their judgment is needed. Switchyard never merges into the default branch.

To set it up, follow [Setup](docs/setup.md), or have a coding assistant follow it. To run it, read the [operating guide](docs/guide.md).

## How it works

**Plans.** A plan is a Markdown file of numbered increments, each with a Goal and Done-when checks. `switchyard plan start` creates a `plan/NAME` branch. For each increment, an Implementer engineer opens a PR against the plan branch. Once that PR is ready, Switchyard merges it into the plan branch and starts the next increment. After the last one, it opens a PR from the plan branch to the default branch and notifies the operator.

**Issue runs.** For work that fits one PR, `switchyard issue start` runs a GitHub issue that has a Goal and Done-when checks. An Implementer engineer opens a PR for it against the default branch, and Switchyard reviews and revises that PR until it's ready for the operator to merge.

**Review.** A Reviewer engineer reviews every new head of a PR. An Implementer engineer fixes the blocking findings or replies with reasons, and fixes failed checks. A PR is ready when the latest review of its head is clean and no check on it failed. Switchyard also reviews and revises any PR labeled `switchyard`, and leaves it for the operator to merge.

**Retry, don't pause.** A turn that fails or times out is retried, and duplicate work is fine. Switchyard pauses and notifies the operator only when a finding is escalated, an engineer is blocked, or a review or retry allowance runs out.

**Two VMs.** A dispatcher on one VM sweeps the enabled repositories over GitHub's REST API and records state in SQLite. It runs the native Claude Code, Codex and OpenCode CLIs on a separate engineer VM through Rex. The engineer VM is the sandbox: engineers run without permission prompts, and anything they break is rebuilt by provisioning. Neither VM holds a GitHub token. A ruleset keeps engineers off the default branch.

**Recovery.** GitHub is the source of truth. A restart reconciles from GitHub and the recorded turns, so there is no shutdown protocol.

## Docs

- [Setup](docs/setup.md): the environment, deploying Switchyard and enabling a repository.
- [Operating guide](docs/guide.md): how to run Switchyard. `switchyard guide` prints it.
- [Architecture](docs/architecture.md): the dispatcher, commands, configuration and scripts.
- [Planning guide](docs/planning.md): how to write a plan.
- [Releases](docs/releases.md): cutting, deploying and checking a release.
- [CONTEXT.md](CONTEXT.md) and [ADRs](docs/adr/): current direction and decisions.

## Development

Switchyard needs Node.js 26 LTS (`.node-version`) and pnpm (`packageManager`). Node.js runs the TypeScript sources directly. Run `pnpm install`, then `pnpm format:check`, `pnpm lint`, `pnpm typecheck` and `pnpm test`, the same checks CI runs.

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before making changes. Switchyard is licensed under the [MIT License](LICENSE).
