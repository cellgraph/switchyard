# Contributing

Switchyard is an open-source project. Before proposing implementation changes, read `AGENTS.md`, `CONTEXT.md`, and the relevant plan and ADRs.

## Workflow

1. Create a feature branch from `main`.
2. Make a focused change and add tests for behavior and failure recovery.
3. Run `pnpm run format:check`, `pnpm run lint`, `pnpm run typecheck`, and `pnpm test`.
4. Use a semantic commit message and open a pull request to `main`.
5. Allow independent automated agent review and required CI to complete. Resolve blocking findings and verify the configured reviewer's structured evidence and CI results for the exact handoff head. [Verify handoff evidence](docs/autonomous-pr-workflow.md#verify-handoff-evidence)

Pull requests are required for merging. The intended independent review does not imply requiring repository-owner approval on every pull request. Do not weaken repository security settings to make automation pass. No contribution author or automation should merge a Switchyard PR as part of the review/fix workflow.

## Development conventions

Use Node.js 26 LTS and pnpm as recorded in `.node-version` and `package.json`. Install with `pnpm install --frozen-lockfile`. The documented format, lint, typecheck, and test commands are the CI contract. Update `pnpm-lock.yaml` with `pnpm install` whenever dependencies change. Dependency install scripts stay blocked; review any new one and record the decision under `allowBuilds` in `pnpm-workspace.yaml`.

Keep product decisions in `CONTEXT.md` and rationale in sequential ADRs under `docs/adr/`. Implementation plans live in `docs/plans/` and use sequential numbers beginning with `001`.
