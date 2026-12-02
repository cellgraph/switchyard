# Contributing

Switchyard is an open-source project. Before proposing implementation changes, read `AGENTS.md`, `CONTEXT.md`, and the relevant plan and ADRs.

## Workflow

1. Create a feature branch from `main`.
2. Make a focused change, tested according to the [testing guide](docs/testing.md).
3. Run `npm run format:check`, `npm run lint`, `npm run typecheck`, and `npm test`.
4. Use a semantic commit message and open a pull request to `main`.
5. Allow independent automated agent review and required CI to complete. Resolve blocking findings and verify the configured reviewer's structured evidence and CI results for the exact handoff head. [Verify handoff evidence](docs/autonomous-pr-workflow.md#verify-handoff-evidence)

Pull requests are required for merging. The intended independent review does not imply requiring repository-owner approval on every pull request. Do not weaken repository security settings to make automation pass. No contribution author or automation merges into `main`. Switchyard may merge increment PRs into plan branches.

## Development conventions

Use Node.js 26 LTS and npm as recorded in `.node-version` and `package.json`. Install with `npm install`. The documented format, lint, typecheck, and test commands are the CI contract. Update the lockfile whenever dependencies change.

Keep product decisions in `CONTEXT.md` and rationale in sequential ADRs under `docs/adr/`. Implementation plans live in `docs/plans/`, use sequential numbers beginning with `001` and follow the [planning guide](docs/planning.md).
