# Review guidance and evidence

## Risk-based review

Aim for software that is reliable and maintainable enough for its expected use. The Reviewer decides whether a defect blocks. The Implementer fixes blocking findings or replies with reasons. There is no Adjudicator. [ADR-0008](adr/0008-run-plans-unattended.md)

Assess findings in light of the actual operating environment, expected usage and trust boundaries. Weigh four factors together.

- **Likelihood.** How realistically could the triggering conditions occur?
- **Impact.** What happens if they occur?
- **Recoverability.** How easily can operators detect, contain and correct the problem?
- **Correction cost.** What implementation and maintenance complexity would the fix introduce, and is that cost proportionate to the risk?

Prefer simple, coherent invariants that cover related cases. Add special-case protection when the operational risk justifies the complexity.

### Operating model

Judge findings against how Switchyard actually runs:

- one controller process
- one operator
- trusted hosts
- duplicate agent work is acceptable
- reconciliation after restart, and retrying a turn, are the recovery mechanisms

Normal operation is the expected path plus ordinary retries and restarts. These are not normal operation unless they have been observed in practice:

- a crash or signal arriving at one exact moment
- a lost or duplicated API response
- an operator or another tool acting between two reads
- a fault injected or simulated to reproduce a finding

A state that the next sweep or retry corrects is not a defect. Neither is an error the operator sees and resolves by running the command again.

### Blocking findings

A finding blocks only when both of these hold:

- its trigger occurs in normal operation
- reconciliation, retry or rerunning the command does not recover from it

Correction cost includes the permanent cost of the mechanism a fix adds. Prefer fixes that remove code. A new state, column, option or protocol to cover a rare case usually costs more than the case.

### Reviewer responsibilities

Post only blocking findings, each as an inline comment that states three things:

- **Trigger:** how it happens in normal operation
- **Observed effect:** what the operator would see
- **Recovery:** why the next reconciliation, retry or rerun doesn't correct it

Put optional improvements in the review body: at most three, one line each. Don't report speculative hardening or obscure scenarios. Reason from the code as it runs. Don't build fault injections or simulated API failures to produce a finding.

For tests, ask whether each one would fail if the behavior broke. A test that can't fail, or that tests mechanism rather than behavior, is a finding. [Testing guide](testing.md)

Unneeded mechanism is a blocking finding. This includes new states, flags, tables, guards, options or procedures that the increment's Done-when checks don't require, mechanism added to fix an earlier finding, and places where a simpler approach would satisfy them.

### Implementer responsibilities

Fix each blocking finding with the smallest change that removes its trigger, or reply on its thread with reasons when it doesn't meet the blocking rule. If the suggested fix adds mechanism, look for a simpler one and say which you chose. Act on an optional improvement only when it makes the code smaller or simpler. Otherwise leave it without a reply. Escalate tradeoffs that need the operator's judgment.

### Review progression

Start with a comprehensive review. After a revision, verify the corrections and look for regressions. A substantial revision or a material architectural change may warrant a broader review. In follow-up rounds, report new findings only if they would block. Each revised head still needs its own review evidence.

## Review evidence and inspection

Phase B1 retired automatic Codex review ingestion and controller-authored review and disposition comments. In B2, review and PR comment webhooks signal lifecycle and CI observation through the same read-only reconciler used for discovery. Named agents retrieve and publish substantive review and disposition content through the [autonomous workflow](autonomous-pr-workflow.md).

GitHub holds reviews, individual findings, disposition reasoning and issue content. The SQLite evidence store records structured metadata for later review corroboration:

- A review has a local ID, a workflow association and the full reviewed head SHA. It records a clean, findings or incomplete outcome. A completed review includes a native GitHub review ID, a completion timestamp and an explicit list of finding references, empty for a clean outcome.
- A finding refers to a GitHub review comment within the owning workflow's PR. A comment ID can belong to only one recorded review per workflow, across all heads. A finding can have an accept, reject, defer or escalate disposition and a reference to the GitHub comment containing the published reasoning. A deferral has a GitHub repository and issue number. A repeated write of the same normalized disposition is harmless. Changes require the expected prior disposition, with `null` for the first write.
- An accepted finding can include `claimedResolvingHeadSha`, an uncorroborated reference to a commit that may resolve it. The claim alone cannot clear a blocker. The store preserves metadata for prior heads independently of current lifecycle or CI.

The store accepts structured references as metadata. Phase D adds agent-owned publication, identity and reference corroboration, and handoff policy. [ADR-0006](adr/0006-orchestrate-through-native-tools.md#github-and-the-first-workflow)

Set `SWITCHYARD_DB_PATH` to the controller's database to inspect the recorded metadata.

```sh
npm start -- --review-status owner/repo#7
```

The command returns the current recorded SHA and any review metadata, including entries for earlier heads. Ordinary B2 reconciliation records lifecycle and CI. Review references recorded separately remain inspectable even after closure or reopening.

The automatic Codex integration can still independently review Switchyard's development PRs. The observed marker protocol, imported-text model and controller publication design are historical. [ADR-0003](adr/0003-durable-review-evidence-and-publication.md) · [Plan 001](plans/001-pr-review-loop.md)
