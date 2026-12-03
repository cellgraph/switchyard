# ADR-0008: Run plans unattended

- Status: Accepted
- Current status: [ADR-0009](0009-controller-writes-and-repository-rules.md#superseded) supersedes the controller's read-only GitHub access and the required-CI merge gate.
- Date: 2026-12-02
- Supersedes: parts of [ADR-0006](0006-orchestrate-through-native-tools.md) listed below, and [ADR-0007](0007-graceful-controller-shutdown.md)

## Context

The goal is to run a multi-increment plan for one to two hours without the operator, and to involve the operator only when their judgment is needed.

Switchyard can't do that today. Every increment waits for a manual merge. Any `failed` or `unknown` turn pauses for the operator. One unresolved turn anywhere blocks all dispatch. Turns have no time limit, and an App token can end a turn after one hour.

Most of these stops trace back to a single rule: never replay work whose outcome is uncertain. That rule, plus requirements inferred while writing plans and reviewing PRs, produced most of the controller's mechanism. Duplicate work turns out to be cheap. Agents read GitHub for context and can recognize work that is already done. Stopping the system costs far more.

## Decisions

### Retry instead of pausing

- An `unknown`, `failed` or timed-out turn is retried as a fresh attempt, up to a small bound. Each retry prompt says an earlier attempt may have partly completed the work, so the agent checks the branch, PR and comments first.
- Every turn has a time limit. When it expires, Switchyard interrupts the turn and treats it as unknown.
- Duplicate comments, reviews and pushes are acceptable.
- Notify the operator only in these cases:
  - an escalated finding
  - an exhausted review or revision allowance
  - retries are used up
  - an agent reports it is blocked
  - a plan is ready for review
- Dispatch is no longer serialized across the whole system. Placements set how many turns run at once.

### Plan branches

- Starting a plan creates `plan/<plan-file-name>` from the default branch.
- Increment PRs target the plan branch. Switchyard merges each one once the review gate and required CI pass on its head. Then the next increment starts.
- After the last increment, Switchyard opens one PR from the plan branch to the default branch and notifies the operator.
- Only humans merge into the default branch. A GitHub ruleset enforces this, not prompt text.
- Switchyard reads the plan from the default branch when each increment starts. The operator changes a plan by editing it on the default branch. There is no revision pinning or blob verification.
- Plans follow the [planning guide](../planning.md).

### Run native CLIs directly through Rex

- Rex launches `codex exec` or `claude -p` with JSON output redirected to a file. The controller copies the file back and parses it.
- The agent VM needs Rex and the provider CLIs, but no Switchyard code.
- This removes the remote executor, its claim and correlation protocol, and the Codex SDK dependency.
- Rex block state is a convenience. If it's lost, the turn is retried.

### Crash recovery is the shutdown path

On SIGTERM the controller stops taking new work and exits. On restart it reconciles from GitHub and the recorded attempts. There is no drain or admission protocol and no `--closed-admission` mode.

### Trust one source of GitHub evidence

A single authenticated REST read is authoritative for a PR's lifecycle, head, reviews and checks. Switchyard does not require several APIs to agree.

### Runtime safety comes from the VM

Agents are not adversaries. The risk is an agent making an expensive mistake, so the boundary is about what a mistake can reach:

- Agents run on a separate, disposable VM, with their native permission prompts bypassed. Anything they break there is rebuilt by provisioning.
- The VM holds no controller database and no GitHub credential. Its only secrets are the provider CLI logins, which stay because Switchyard uses subscription billing rather than API keys.
- On GitHub, an agent's mistakes land on a branch or PR. A ruleset keeps apps off the default branch.

This replaces in-VM isolation between agents, Rex and Switchyard on the agent VM.

### Secrets stay off the VMs

- Agents and the controller reach GitHub through [exe.dev integrations](https://exe.dev/docs/integrations-github), which add credentials outside the VM. Agents get read-write access to their repositories. The controller gets read-only access. No VM holds a GitHub token or App private key, so no token needs creating, copying or refreshing, and turn length isn't limited by token expiry.
- The Switchyard GitHub App remains only as the webhook source. The controller holds its webhook secret.
- Notifications go to the operator's exe.dev app through the `notify` integration. Telegram is retired.

### Complexity is a cost in review

Review and adjudication count added mechanism as part of a fix's cost.

A finding blocks only when both of these hold:

- its trigger occurs in normal operation
- the next reconciliation or retry does not recover from it

[Review guidance](../reviews.md#risk-based-review)

## Superseded

From ADR-0006:

- pausing on uncertainty, and "a timeout, disconnect or new PR head alone cannot justify replay"
- operator abandonment and outcome recovery
- "Switchyard never merges a PR automatically", which now applies only to the default branch
- the single-assignment Rex executor
- the Codex SDK as the Codex interface
- App installation tokens created by the controller for agent turns, and Telegram delivery

All of ADR-0007, including REST and GraphQL merge corroboration.

The PR workflow's evidence and handoff rules otherwise stand.

## Consequences

Agents occasionally repeat work. The operator reviews larger units of change, one plan branch at a time, and tests them as a whole.

[Plan 007](../plans/007-unattended-plan-execution.md) implements this decision. Code made unnecessary by these decisions is removed, not kept for compatibility.
