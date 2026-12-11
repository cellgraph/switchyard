# Switchyard architecture

[ADR-0008](adr/0008-run-plans-unattended.md) and [ADR-0009](adr/0009-controller-writes-and-repository-rules.md) record the current decisions.

## Controller

One Node.js process on the controller VM, run by systemd as `switchyard serve`. It needs no build step: Node.js runs the TypeScript sources directly.

Every `sweepIntervalSeconds`, a sweep:

1. Lists open PRs in each enabled repository with one GitHub REST request, and matches each plan to its increment PR and each [issue run](#issue-runs) to its PR. It reads the issue of each run whose PR isn't open yet. Each plan's current increment PR and plan-branch PR has a workflow, as does each other same-repository PR labeled `switchyard`, including those that issue runs open. Other PRs get no turns and don't appear in `status`. The workflow ends when its PR closes, loses its label, or its repository is no longer enabled, and its running turn is stopped.
2. Stops the running turns of ended workflows, plans and issue runs, and settles turns whose Rex block has closed. It copies the turn's output back, parses it, and for a Reviewer checks that GitHub shows the named review by `agentLogin` on the commit it names.
3. Takes each workflow's next step, then each plan's, then each issue run's. Pure functions in `src/decide.ts` choose them: `decide` for a PR, `decidePlan` for a plan and `decideIssue` for an issue run.
4. At most once an hour, removes old turn directories and Codex sessions from the agent VM, as described under [Turns](#turns). Other sweeps only measure the agent VM's free disk.
5. Sends notifications for newly paused workflows, plans and issue runs, for plans ready for review, for opt-in PRs that become ready to merge, and when the agent VM's free disk is low. Each notification about a PR is also a comment on it that mentions `operatorLogin` and says what the PR needs, so it shows up in the operator's GitHub notifications. The controller records each notification and comment once it's accepted, so each event gets one of each, and retries a failed one on the next sweep. With `notifications` off, it sends nothing to `notifyUrl` and records no notification. The comments are the same.

Every step commits as it goes. SIGTERM ends the process, and the next start continues from GitHub and the recorded turns.

### PR workflow

A PR is ready when the latest agent review of its head is clean and no check run on that head has failed. Pending or absent checks don't hold it back. The repository's own rules decide whether a merge waits for them. The Reviewer reviews each new head, and again after every Implementer turn. The Implementer fixes findings or replies with reasons, and fixes failed checks. Only the Reviewer clears a finding. Drafts wait. The turn prompts carry the blocking rule from the [review guide](reviews.md) in their own text, because a target repository may not have that guide: the Reviewer posts only findings whose trigger occurs in normal operation and that reconciliation, retry or a rerun doesn't recover from, plus at most three optional improvements in the review body. The prompts also tell agents to prefer native tool and runtime capabilities, that they have no access to the repository's infrastructure, and to write operational concerns as non-blocking notes for the operator (see the [review guide](reviews.md#notes-for-the-operator)). The Implementer fixes each blocking finding with the smallest change that removes its trigger.

A failed, unknown or timed-out turn on an unchanged head is retried as a fresh attempt, whose prompt asks the agent to check for earlier partial work. A workflow pauses, and the operator is notified, when an Implementer escalates a finding, an agent reports it is blocked, the review or revision allowance is used up, or a turn's attempts are used up. `switchyard resume` continues it with fresh counts.

### Plans

`switchyard plan start OWNER/REPO docs/plans/NAME.md` reads the plan from the default branch and creates `plan/NAME` from the default branch's head. If `plan/NAME` already exists, from an earlier run or a start that failed after creating it, the command refuses and says to delete the branch with `git push origin --delete` and run it again. Then each sweep runs the plan's increments in order:

1. When an increment starts, the controller reads the plan file from the default branch again and finds the increment's `### N. Title` section. An Implementer turn gets that text and opens a PR from `increment/NAME/N` against the plan branch. A retry reuses that branch and its open PR.
2. The open same-repository PR from `increment/NAME/N` against the plan branch is the increment's PR. A PR from any other branch, such as a leftover duplicate from an earlier increment, is an ordinary PR: it gets turns only if labeled `switchyard`, and never merges. The increment PR goes through the PR workflow above. The Reviewer's and Implementer's prompts name the plan file on the default branch and the increment, whose Goal and Done-when checks are the requirements. The Implementer replies that a finding asking for more is out of scope.
3. When it's ready, the controller merges it into the plan branch with `mergeMethod`, pinned to the reviewed head. If GitHub refuses, for example because the repository requires checks that haven't passed, the next sweep tries again.
4. Once the increment PR has merged, the next increment starts. An increment PR closed without merging starts its increment again.
5. When the plan file has no next increment, the controller opens a PR from the plan branch to the default branch and notifies the operator. Its description gathers each `Notes for the operator` section from the descriptions and reviews of the PRs merged into the plan branch since the plan started. That PR goes through the PR workflow too, reviewed against the whole plan, and becomes ready but never merges. The plan ends when it closes.

An increment's start turn is retried like any other turn. The plan pauses, and the operator is notified, when the turn's attempts are used up or the Implementer reports it is blocked. A start turn that succeeds without an open increment PR counts as a failed attempt. `switchyard plan resume` continues a paused plan. `switchyard plan stop` forgets a plan and stops its running turn, and leaves its branches and PRs on GitHub. Its PRs then become ordinary PRs: labeled `switchyard`, they're reviewed and revised but never merged; unlabeled, they get no turns.

The controller only merges into plan branches, and never merges the default branch into a plan branch. A ruleset keeps apps off the default branch. The controller checks an increment PR's base before it asks GitHub to merge, but GitHub merges into the PR's base at the time of the request. If someone retargets the PR to the default branch in between, only the ruleset refuses the merge, so the ruleset is part of this guarantee. The next sweep sees the new base and stops treating the PR as an increment PR.

### Issue runs

`switchyard issue start OWNER/REPO#N` refuses unless the issue is open and its description has a `**Goal:**` line and a `**Done when:**` list, as a plan increment has. Then each sweep, until the run's PR is open, reads the issue. A closed issue ends the run and stops its turn. Otherwise an Implementer turn gets the issue's description and opens a PR from `issue/N` against the default branch, labeled `switchyard`, that closes the issue. The open same-repository PR from that branch, with that label, is the run's PR. It's retried and paused like an increment's start turn, and the operator is notified of a pause. Running `issue start` again continues a paused run. Once the PR is open, it's an ordinary labeled PR: the run stays recorded until the PR closes so that its opening turn, if still running, keeps its deadline, and the Reviewer's and Implementer's prompts name the issue, whose Goal and Done-when checks are the requirements and whose comments aren't.

### Turns

A turn runs `claude -p` or `codex exec` with JSON output on the agent VM through Rex, as configured for each role. The controller creates a Rex session, copies the prompt and result schema into `~/switchyard-turn-REPO-ID-TIME`, runs the CLI in a block, and copies the directory back once the block has closed. Then it kills the session. The start time in the name keeps it unused after a rebuilt database starts turn IDs again. The prompts tell agents to clone inside that directory, and not to run `codex` or `claude` from the shell (see [Delegation](../CONTEXT.md#delegation)). When a turn ends, in a session of its own, the controller removes everything in the directory except `prompt.md`, `schema.json`, `output`, `stderr` and `exit`. Housekeeping removes turn directories and Codex sessions last changed more than `retentionDays` ago, except the directories of running turns. Claude Code removes its own sessions older than its `cleanupPeriodDays` setting, which provisioning sets from `CLAUDE_RETENTION_DAYS`. Codex has no such setting, so its sessions in `~/.codex/sessions` and `~/.codex/archived_sessions` are removed with `codex delete`, which also drops them from Codex's SQLite index. It then measures free disk, as every other sweep does too, and the operator is notified once when it falls below `minFreeDiskGiB`, again only after it has recovered. `status` shows the last run, what it removed, and any failure, which the next sweep retries. `status` measures the agent VM's free disk space through Rex each time it runs. A turn past `turnTimeoutMinutes` is killed and counts as unknown. At most `maxConcurrentTurns` run at once.

### GitHub rate limit

The controller's integration and the agents' integrations act as one GitHub App installation, so they share its hourly limit. The controller records the remaining count from every response and shows it in `status`. A whole smoke run, with three turns, used 22 requests, so nothing holds work back for the limit. A failed request is retried on the next sweep, and a turn that keeps failing pauses its workflow. A sweep reads checks only for PRs whose head has a clean review, once each sweep, because a rerun job can change a head's result. A plan reads its plan file when an increment starts, and reads a PR when its increment PR leaves the open list.

## Commands

| Command                                  | Effect                                                                                                                                                                                                                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `switchyard guide`                       | Print the [operating guide](guide.md), without configuration, database or credentials                                                                                                                                                                             |
| `switchyard help`                        | Print the commands and point to the guide                                                                                                                                                                                                                         |
| `switchyard serve`                       | Sweep repeatedly                                                                                                                                                                                                                                                  |
| `switchyard reconcile`                   | Read the enabled repositories once and print status, without turns                                                                                                                                                                                                |
| `switchyard status [--json]`             | Deployed release and commit, agent VM Rex and provider CLI versions, rate limit, agent VM free disk, last housekeeping, last sweep, each plan's progress, each issue run whose PR isn't open yet, and the workflow state and turns of each PR Switchyard works on |
| `switchyard check RELEASE`               | Read the enabled repositories once, and fail unless the controller runs RELEASE, reads them all, and reaches an agent VM with the release's pinned versions                                                                                                       |
| `switchyard resume OWNER/REPO#N`         | Continue a paused workflow with fresh review, revision and retry counts                                                                                                                                                                                           |
| `switchyard issue start OWNER/REPO#N`    | Run an open issue until its PR, labeled `switchyard`, is open, or continue a paused run                                                                                                                                                                           |
| `switchyard plan start OWNER/REPO PATH`  | Create the plan branch from the default branch and run the plan at PATH                                                                                                                                                                                           |
| `switchyard plan resume OWNER/REPO PATH` | Continue a paused plan with fresh retry counts                                                                                                                                                                                                                    |
| `switchyard plan stop OWNER/REPO PATH`   | Stop running a plan, leaving its branches and PRs on GitHub                                                                                                                                                                                                       |

## Configuration

The file at `SWITCHYARD_CONFIG` (default `/etc/switchyard/config.json`) sets:

- `githubApiUrl`, `sweepIntervalSeconds`, `databasePath`
- `repositories`: each `OWNER/REPO` set up as [Setting up Switchyard](setup.md#4-enable-a-repository) describes
- `notifications`: whether the controller sends direct notifications, `true` (default) or `false`. Comments on PRs don't depend on it.
- `notifyUrl`: the endpoint for direct notifications, required unless `notifications` is `false`
- `agentRexServer`: the agent VM's Rex server, as `rex -S` takes it
- `agentLogin`: the GitHub login agent reviews appear under
- `operatorLogin`: the GitHub login of the operator, which comments mention when a PR needs them
- `timeZone`: for notification and `status` times
- `reviewer` and `implementer`: each `{"provider": "claude" | "codex", "model": "...", "effort": "..."}`. `effort` is optional and goes to Claude as `--effort` and to Codex as `model_reasoning_effort`. Without it, the model's default applies.
- optional limits, with defaults: `maxConcurrentTurns` (2), `turnTimeoutMinutes` (45), `maxAttempts` (3), `maxReviews` (6), `maxRevisions` (5)
- `mergeMethod`: how increment PRs merge into plan branches, `squash` (default), `merge` or `rebase`
- `retentionDays` (14): how long finished turn directories and Codex sessions stay on the agent VM
- `minFreeDiskGiB` (10): free disk on the agent VM below which the operator is notified

The controller holds no GitHub credential. It reaches GitHub through `githubApiUrl`, with write access for creating plan branches, merging increment PRs, opening plan-branch PRs and commenting on PRs.

## Scripts

These scripts work on a fresh Ubuntu VM with systemd that's reachable over SSH with passwordless sudo. Values for a particular environment, and the scripts that create its VMs, live with that environment, outside this repository.

`scripts/versions` pins the Rex, Claude Code and Codex versions, and `.node-version` pins Node.js. The deploy and provisioning scripts install the pinned versions, and a release carries its pins. [Releases](releases.md) says how to cut, deploy and check one. The deploy and check scripts need only bash, git and SSH on the machine that runs them, and ask nothing.

- `scripts/deploy HOST RELEASE CONFIG_JSON` installs the release's pinned Node.js, pnpm and Rex package, holding Rex at its version, without starting a Rex server. It copies the release's commit with `git archive`, records the release and commit in `release.json` for `status`, installs its dependencies from a store shared by all releases, and restarts the service. It prints the SSH key the controller uses to reach the agent VM, which the environment must authorize. It fails unless a read of the repositories succeeds afterwards.
- `scripts/check HOST RELEASE` runs `switchyard check RELEASE` on the controller over SSH.
- `scripts/provision-agent HOST ENV_FILE` installs the pinned Claude Code and Codex CLIs, the Node.js they run on, and the pinned Rex package, held at its version. It restarts the agent's Rex server if it runs another version, which ends its running turns. It installs no repository's tools: agents set those up as each repository's agent instructions say. It points `git` and `gh` at the configured GitHub host and installs the environment's global agent instructions as `~/.codex/AGENTS.md` and `~/.claude/CLAUDE.md`. It sets Claude Code's `cleanupPeriodDays` in `~/.claude/settings.json` to the environment's `CLAUDE_RETENTION_DAYS`. Provider logins are a one-time interactive step.
- `scripts/smoke CONTROLLER_HOST AGENT_HOST FIXTURE_REPO` needs issues enabled, a `switchyard` label and the two-increment plan `docs/plans/001-statistics.md` on the fixture's default branch:
  1. An agent opens a PR labeled `switchyard` with a planted defect, and an unlabeled PR. It sees the fixture's CI pass on the first PR's commit, and is refused on the default branch.
  2. The controller reports the PR at its head.
  3. Review and revision bring it to a new, ready head, where the defect is fixed and no check failed. GitHub shows an agent review of that head and one ready-to-merge comment mentioning `operatorLogin`, no turn sessions are left in Rex, the fixture's turn directories hold no clones, and `status` shows the deployed release, the agent VM's free disk and the release's pinned versions on it, and a housekeeping run without failure. The unlabeled PR isn't in `status` and has no agent review, and the test closes it.
  4. After the PR closes, the controller stops reporting it.
  5. An agent opens an issue with a Goal and Done-when checks. `issue start` runs it, and `status` shows the run until an Implementer's PR is open from `issue/N` to the default branch, labeled `switchyard` and closing the issue. That PR reaches a ready head that does what the issue asks, with the same evidence as step 3. The test closes the issue and the PR, and the controller stops reporting the PR.
  6. `plan start` runs the plan to a plan-branch PR, the controller records the plan-ready notification as sent, or none if `notifications` is off, and the plan PR has one plan-ready comment mentioning `operatorLogin`. Each increment's PR from this run merged into the plan branch after an agent review of its merged head. The plan branch's code does what the plan asks and passes `node --test`.
  7. The plan-branch PR reaches a ready head with an agent review, and stays open. No turn sessions are left in Rex, and the turn directories hold no clones.
  8. The test closes the plan's PRs and deletes its branches, and the controller stops reporting the plan. If the test fails, it cleans up whatever it opened the same way.
- `node scripts/rex-soak.ts REX_SERVER [COUNT]` runs 100 no-op turns through the controller's Rex runner and checks that the agent's Rex server ends with the sessions it started with.
