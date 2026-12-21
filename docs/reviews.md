# Review guidance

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

- one dispatcher process
- one operator
- trusted hosts
- duplicate engineer work is acceptable
- reconciliation after restart, and retrying a turn, are the recovery mechanisms

Normal operation is the expected path plus ordinary retries and restarts. These are not normal operation unless they have been observed in practice:

- a crash or signal arriving at one exact moment
- a lost or duplicated API response
- an operator or another tool acting between two reads
- a fault injected or simulated to reproduce a finding
- the switch from the previous release: work in flight during the deploy, and old state that the operator migrates or cleans up once

An input or configuration that is valid but that the project doesn't use isn't normal operation either. Judge findings against the inputs, data and configuration actually in use.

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

Unneeded mechanism is a blocking finding. This includes new states, flags, tables, guards, options or procedures that the increment's Done-when checks don't require, mechanism added to fix an earlier finding, mechanism that duplicates what a tool or runtime the change uses does natively, and places where a simpler approach would satisfy them.

### Notes for the operator

The engineer VM is the engineers' sandbox. Anything on it is theirs to install, run or break: tools, databases, containers, a browser, the whole system. Outside it they have GitHub and the public internet, and nothing else: none of the repository's deployed environments, their databases, or its cloud accounts. A check that still can't run on the engineer VM is left to CI, with a note saying which check and why. A concern that needs the repository's deployed environments or cloud accounts, such as a deploy, their configuration, a migration on live data or operations, goes to the operator as a note, under a `## Notes for the operator` heading: the Implementer's in the PR description, the Reviewer's in the review body. They aren't handled in code, and they don't block. When a plan finishes, the plan PR's description gathers the notes from its increment PRs.

### Implementer responsibilities

Fix each blocking finding with the smallest change that removes its trigger, or reply on its thread with reasons when it doesn't meet the blocking rule. If a finding you declined is raised again, fix it or escalate: don't decline it a second time. If the operator has already decided it on the thread, follow that decision. If the suggested fix adds mechanism, look for a simpler one and say which you chose. Act on an optional improvement only when it makes the code smaller or simpler. Otherwise leave it without a reply. Escalate tradeoffs that need the operator's judgment.

### Review progression

Start with a comprehensive review. After a revision, verify the corrections and look for regressions. A substantial revision or a material architectural change may warrant a broader review. In follow-up rounds, report new findings only if they would block. If you don't accept the Implementer's reasons for declining a finding, raise it once more and say why they don't hold. A disagreement that remains goes to the operator. Each revised head still needs its own review evidence.
