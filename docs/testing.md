# Testing

Tests exist to catch failures the operator would otherwise see. A test that can't fail when the behavior breaks is a cost, not coverage.

Most real failures come from wrong assumptions about the outside world: provider CLIs, GitHub and credentials. Handwritten fakes share the code's assumptions, so they can't catch these. Test against real systems and real recorded data instead.

## Layers

- **End-to-end smoke test.** In a fixture repository, a PR, an issue and a small two-increment plan run through the real controller, Rex, provider CLIs on an inexpensive model, and GitHub, each to a ready PR. Run it on demand and before each deploy, not on every commit. It verifies what the operator cares about: issues and plans run unattended.
- **Decision tables.** The controller's decisions live in one pure function: given recorded state and a GitHub snapshot, return the next action. Test it with tables of cases. No fakes are needed.
- **Recorded fixtures at the edges.** Parsers are tested against real `codex exec`, `claude -p` and `opencode run` output and real GitHub REST responses saved as fixtures. When a provider changes its format, refresh the fixture.
- **Type checking.** Wiring, plumbing and SQL are covered by the type checker and the smoke test. They don't get unit tests.

## Rules

- Add a test for a bug that actually happened, not for every review finding.
- Don't test race windows that reconciliation or retry recovers from.
- Delete tests with the code they cover.
- Map plan Done-when checks to the smoke test where they're observable end to end.
