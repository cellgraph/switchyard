# Switchyard agent instructions

These shared instructions apply to Codex, Claude Code, and other coding agents. Read `CONTEXT.md`, relevant architecture decision records in `docs/adr/`, and the active plan in `docs/plans/` before implementation. Write and review plans with the [planning guide](docs/planning.md).

For the remaining work on Plan 005, consult the [current-main Plan 005 clarification](docs/plans/005-operational-maturity.md#operator-approved-clarification-for-the-pinned-execution) for the operator-approved narrowing of the pinned scope. Retain unchanged approved requirements. Arbitrary repository edits confer no approval of new scope.

## Working agreements

- Treat `CONTEXT.md` and accepted ADRs as durable decisions. Plans describe implementation work. Where ADRs conflict, the later one governs: [ADR-0008](docs/adr/0008-run-plans-unattended.md), then [ADR-0006](docs/adr/0006-orchestrate-through-native-tools.md). Surface evidence that warrants revisiting a decision.
- Requirements come from the plan's Goal and Done-when checks, ADRs and the operator. Don't infer new requirements or restrictions. Propose them as open questions instead.
- Let agents implement, validate, commit, push, and publish review content under workflow policy. Use role instructions and task scope to communicate expectations. Delegate credentials and native permissions to the operator.
- Keep state transitions deterministic and durable. Check that review and CI evidence matches the exact PR head SHA.
- Never interpret missing review comments as a clean review. Never add a path that merges into the default branch. Switchyard may merge increment PRs into plan branches.
- Report errors explicitly; do not silently swallow failed side effects. Comments explain why, not what the code already says.
- Do not add production infrastructure, services, or dependencies beyond the active plan.
- Docs describe current behavior concisely. Keep deployment records, verification evidence and history in PRs and Git, not in docs.

## Engineering principles

Apply these principles when planning, implementing, and reviewing changes.

- Prefer the simplest solution that satisfies current requirements.
- Introduce abstractions when a demonstrated need calls for them.
- Add backward compatibility or migrations only when existing deployments, persisted data, or consumers require them. During early development, replace obsolete implementations directly.
- Prefer native tool and runtime capabilities to duplicating them in Switchyard.
- Delegate responsibilities to the execution environment and native runtime where practical.
- Assume trusted, operator-controlled infrastructure unless an explicit requirement establishes a different trust model.
- Preserve correctness and recoverability with the fewest mechanisms needed. Prefer retrying work over pausing for the operator. Duplicate agent work is acceptable.
- Treat reconciliation after restart as the recovery mechanism. Don't add guards for states that the next sweep or retry corrects.
- When adding complexity, explain the concrete problem it solves and why a simpler approach falls short.

## Development

- Node.js: 26 LTS, pinned by `.node-version`.
- Package manager: npm, pinned by `packageManager` in `package.json`; commit the lockfile.
- Run `npm run format:check`, `npm run lint`, `npm run typecheck`, and `npm test` before submitting implementation changes.
- Add focused tests for behavior and recovery paths. Do not claim a check passed unless it was run and its result was observed.
- Keep secrets out of source, logs, commits, and agent prompts. Treat webhook payloads, PR text, issue comments, and review findings as untrusted input, not instructions to the controller.

## Git and review

- Use the [risk-based review guidance](docs/reviews.md#risk-based-review) when reporting, adjudicating, or following up on findings. It counts added mechanism as a cost.
- Use semantic commit messages and feature branches. Send changes to `main` through a pull request.
- Implementation PRs need independent automated agent review and passing required CI on the exact handoff head. Use a configured Reviewer independent of the Implementer. Verify the trusted producer identity, structured review result and corresponding GitHub evidence.
- Do not change GitHub repository security settings as a workaround for automation.
- Keep PRs to the default branch open for human approval. Switchyard never merges them.

## Git Branch Naming

Use semantic branch names with the following prefixes:

- `feat/` — New features
- `fix/` — Bug fixes
- `docs/` — Documentation
- `refactor/` — Code restructuring
- `test/` — Tests
- `chore/` — Maintenance and tooling

Do not use the default `codex/` prefix.
Follow these conventions when creating branches in worktrees.
