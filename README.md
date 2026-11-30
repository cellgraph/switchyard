# Switchyard

Switchyard coordinates coding agents through the lifecycle of a software change. Its first workflow is GitHub PR review and revision. Switchyard never merges a pull request.

## First milestone

The accepted design dispatches independent review for eligible PRs in enabled repositories. Agents adjudicate findings and revise the PR when findings or failed required CI need action. Switchyard hands off for human acceptance when review is complete, no blocking findings remain, and required CI passes for the current PR head.

A persistent VM controller uses SQLite and reads GitHub state. Authenticated webhooks and periodic reconciliation keep it current. Agents run through native Codex and Claude Code interfaces on configured, trusted hosts. The operator manages the environments, and agents handle worktrees, validation, commits, pushes and review publication.

## Status and setup

Phase B2 automatically discovers open, non-draft, same-repository PRs in enabled GitHub repositories. A read-only GitHub App observes lifecycle and exact-head CI through startup, periodic sweeps, authenticated webhook signals and operator requests. SQLite retains workflows and evidence references. See the [GitHub App guide](docs/github-app.md), [operating guide](docs/unattended.md) and [review evidence guide](docs/reviews.md).

The [agent CLI](docs/agent-sessions.md) supports explicit local and Rex-placed Codex and Claude Code assignments. The controller owns execution state on its Linux VM and runs remote native turns on a dedicated Linux agent VM. Phase D coordinates autonomous review, adjudication, revisions and human handoff. Use the [approved-plan workflow](docs/approved-plan-workflow.md) to coordinate sequential increments from an operator-approved repository revision.

[ADR-0006](docs/adr/0006-orchestrate-through-native-tools.md) records the accepted architecture, [Plan 003](docs/plans/003-architectural-simplification.md) sequences implementation, and the [architecture overview](docs/architecture.md#current-implementation) describes current behavior.

Development and testing use a separate SQLite database. See the [state model](docs/state-model.md#sqlite-baseline) for database compatibility.

See the [CLI operating guide](docs/cli.md) for local inspection, JSON output, operator actions and Telegram delivery.

## Development environment

- Node.js 26 LTS (see `.node-version`).
- pnpm, pinned by `packageManager` in `package.json`.
- TypeScript with strict checking.

Install dependencies with `pnpm install --frozen-lockfile`. Run `pnpm run format:check`, `pnpm run lint`, `pnpm run typecheck`, and `pnpm test`. `pnpm run format` applies formatting. CI runs the same checks. The webhook and REST fixtures run offline.

`pnpm-workspace.yaml` carries the dependency override and the install-script policy. Dependency install scripts stay blocked, and an unreviewed build script fails the install.

### Release and worktree installs

The controller release and the Rex executor release each run from their own checkout of a reviewed commit with production dependencies only:

```sh
pnpm install --frozen-lockfile --prod --ignore-scripts
```

Agent worktrees install the full dependency set with `pnpm install --frozen-lockfile`. Each worktree keeps its own `node_modules` links. pnpm hard-links package files from one content-addressed store per account, so retained worktrees share files instead of copying them. Keep that store on the filesystem holding the worktrees; across filesystems pnpm copies instead. The default store is `~/.local/share/pnpm/store`. Check it with `pnpm store path`. [pnpm filesystem guidance](https://pnpm.io/faq#does-pnpm-work-across-multiple-drives-or-filesystems)

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before making changes. Use semantic commit messages, work on feature branches, and submit pull requests to `main`. Implementation PRs need independent automated agent review and passing required CI on the exact handoff head.

Switchyard is licensed under the [MIT License](LICENSE).

See [autonomous PR workflow operation](docs/autonomous-pr-workflow.md) for named roles, CLI inspection and controller cutover.
