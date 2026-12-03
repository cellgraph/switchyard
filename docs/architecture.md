# Switchyard architecture

[ADR-0008](adr/0008-run-plans-unattended.md) records the current decisions. [Plan 007](plans/007-unattended-plan-execution.md) rebuilds the controller in increments. Other operating docs describe the previous controller until the plan's cutover.

## Controller

One Node.js process on the controller VM, run by systemd as `switchyard serve`. It needs no build step: Node.js runs the TypeScript sources directly.

Every `sweepIntervalSeconds`, a sweep:

1. Lists open PRs in each enabled repository with one GitHub REST request. Each open, same-repository PR has a workflow. The workflow ends when its PR closes or its repository is no longer enabled.
2. Stops the running turns of ended workflows, and settles turns whose Rex block has closed. It copies the turn's output back, parses it, and for a Reviewer checks that GitHub shows the named review by `agentLogin` on the commit it names.
3. Takes each workflow's next step, chosen by one pure function, `decide` in `src/decide.ts`.
4. Sends notifications for newly paused workflows.

Every step commits as it goes. SIGTERM ends the process, and the next start continues from GitHub and the recorded turns.

### PR workflow

A PR is ready when the latest agent review of its head is clean and every check run on that head has passed. The Reviewer reviews each new head, and again after every Implementer turn. The Implementer fixes findings or replies with reasons, and fixes failed CI. Only the Reviewer clears a finding. Drafts wait.

A failed, unknown or timed-out turn on an unchanged head is retried as a fresh attempt, whose prompt asks the agent to check for earlier partial work. A workflow pauses, and the operator is notified, when an Implementer escalates a finding, an agent reports it is blocked, the review or revision allowance is used up, or a turn's attempts are used up. `switchyard resume` continues it with fresh counts.

### Turns

A turn runs `claude -p` or `codex exec` with JSON output on the agent VM through Rex, as configured for each role. The controller creates a Rex session, copies the prompt and result schema into `~/switchyard-turn-ID`, runs the CLI in a block, and copies the directory back once the block has closed. Then it kills the session. Turn directories stay on the agent VM until [Plan 008](plans/008-agent-vm-housekeeping.md) adds retention. A turn past `turnTimeoutMinutes` is killed and counts as unknown. At most `maxConcurrentTurns` run at once.

### GitHub rate limit

The controller's read-only integration and the agents' integrations act as one GitHub App installation, so they share its hourly limit. The controller records the remaining count from every response and shows it in `status`. A whole smoke run, with three turns, used 22 requests, so nothing holds work back for the limit. A failed request is retried on the next sweep, and a turn that keeps failing pauses its workflow. A sweep reads checks only for PRs whose head has a clean review, once each sweep, because a rerun job can change a head's result.

## Commands

| Command                          | Effect                                                                  |
| -------------------------------- | ----------------------------------------------------------------------- |
| `switchyard serve`               | Sweep repeatedly                                                        |
| `switchyard reconcile`           | Read the enabled repositories once and print status, without turns      |
| `switchyard status [--json]`     | Rate limit, last sweep, and each PR's workflow state and turns          |
| `switchyard resume OWNER/REPO#N` | Continue a paused workflow with fresh review, revision and retry counts |

## Configuration

The file at `SWITCHYARD_CONFIG` (default `/etc/switchyard/config.json`) sets:

- `githubApiUrl`, `notifyUrl`, `repositories`, `sweepIntervalSeconds`, `databasePath`
- `agentRexServer`: the agent VM's Rex server, as `rex -S` takes it
- `agentLogin`: the GitHub login agent reviews appear under
- `timeZone`: for notification times
- `reviewer` and `implementer`: each `{"provider": "claude" | "codex", "model": "..."}`
- optional limits, with defaults: `maxConcurrentTurns` (2), `turnTimeoutMinutes` (45), `maxAttempts` (3), `maxReviews` (6), `maxRevisions` (5)

The controller holds no GitHub credential. It reaches GitHub read-only through `githubApiUrl`.

## Scripts

These scripts work on a fresh Ubuntu VM with systemd that's reachable over SSH with passwordless sudo. Values for a particular environment, and the script that creates its VMs, live in `switchyard-infra`.

- `scripts/deploy HOST COMMIT CONFIG_JSON` installs the pinned Node.js and pnpm, and the Rex command without starting a Rex server. It copies the commit with `git archive`, installs its dependencies from a store shared by all releases, and restarts the service. It prints the SSH key the controller uses to reach the agent VM, which the environment must authorize. It fails unless a read of the repositories succeeds afterwards.
- `scripts/provision-agent HOST ENV_FILE` installs Node.js, pnpm, pinned Claude Code and Codex CLIs, and Rex. It points `git` and `gh` at the configured GitHub host and installs the environment's global agent instructions as `~/.codex/AGENTS.md` and `~/.claude/CLAUDE.md`. Provider logins are a one-time interactive step.
- `scripts/smoke CONTROLLER_HOST AGENT_HOST FIXTURE_REPO`:
  1. An agent opens a PR with a planted defect, sees the fixture's CI pass on its commit, and is refused on the default branch.
  2. The controller reports the PR at its head.
  3. Review and revision bring it to a new, ready head, where the defect is fixed and its checks passed. GitHub shows an agent review of that head, and no turn sessions are left in Rex.
  4. After the PR closes, the controller stops reporting it.
- `node scripts/rex-soak.ts REX_SERVER [COUNT]` runs 100 no-op turns through the controller's Rex runner and checks that the agent's Rex server ends with the sessions it started with.
