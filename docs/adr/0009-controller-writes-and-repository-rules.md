# ADR-0009: The controller writes to GitHub, and repositories own their merge rules

- Status: Proposed
- Date: 2026-12-03
- Supersedes: parts of [ADR-0008](0008-run-plans-unattended.md) listed below

## Context

ADR-0008 gave the controller read-only GitHub access and gated each increment merge on "required CI". Plan branches need GitHub writes in every plan, not just in tests: creating the plan branch, merging each increment PR, and opening the plan-branch PR. With a read-only controller, each of these would have to run on the agent VM through Rex, with a turn, a retry and output parsing around a single API call. Read-only access was a default, not a requirement. The controller and the agents act as the same GitHub integration, and the default-branch ruleset blocks it either way.

Increment 2 treats a head as passing CI only when it has at least one check run and all of them passed. A repository without CI never becomes ready, so Switchyard imposes CI on every operator. Whether a merge needs checks is the operator's choice, and GitHub rulesets already enforce it.

## Decisions

### The controller writes to GitHub

- The controller gets read-write access to enabled repositories through its integration, as agents do. No VM holds a GitHub credential.
- The controller makes deterministic writes itself: it creates plan branches, merges increment PRs into plan branches, and opens plan-branch PRs. Agents still do all implementation, review and revision work.
- Only humans merge into the default branch. A ruleset enforces this for the integration, whichever VM uses it.

### Repositories own their merge rules

- Switchyard merges an increment PR once the review gate passes on its head. It doesn't judge whether CI is required.
- GitHub enforces the repository's rules, such as required checks on plan branches. When GitHub refuses a merge, Switchyard tries again on a later sweep.
- When checks on a PR fail, the Implementer is still sent to fix them. Pending or absent checks don't hold a PR back.

## Superseded

From ADR-0008:

- "The controller gets read-only access."
- "once the review gate and required CI pass on its head", which becomes "once the review gate passes on its head".

## Consequences

Without a ruleset requiring checks, an increment can merge before its CI finishes, and a failure then shows up on the plan branch. Operators who want checks to pass first add that rule to their plan branches. Implementing this decision is part of [Plan 007](../plans/007-unattended-plan-execution.md) increment 3.
