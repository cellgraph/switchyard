# Switchyard

Switchyard runs coding agents through the lifecycle of a software change. It reviews and revises GitHub PRs, and runs multi-increment implementation plans unattended on a plan branch, ending in one PR for the operator to review and test. Switchyard never merges into the default branch.

A controller on one VM sweeps the enabled repositories over GitHub REST and records workflows in SQLite. It runs Codex and Claude Code turns on a separate agent VM through Rex. It notifies the operator only when their judgment is needed.

The [operating guide](docs/guide.md), which `switchyard guide` prints, says how to run Switchyard. The [architecture overview](docs/architecture.md) describes the controller, its commands, configuration and deployment scripts. [ADR-0008](docs/adr/0008-run-plans-unattended.md) and [ADR-0009](docs/adr/0009-controller-writes-and-repository-rules.md) record the current decisions. [Enabling a repository](docs/repositories.md) lists what a repository needs before Switchyard works in it. [Releases](docs/releases.md) says how to cut, deploy and check a release.

## Development environment

- Node.js 26 LTS (see `.node-version`).
- pnpm, pinned by `packageManager` in `package.json`.
- TypeScript 7 with strict checking.

Install dependencies with `pnpm install`. Run `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, and `pnpm test`. `pnpm format` applies formatting. CI runs the same checks.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before making changes. Use semantic commit messages, work on feature branches, and submit pull requests to `main`.

Switchyard is licensed under the [MIT License](LICENSE).
