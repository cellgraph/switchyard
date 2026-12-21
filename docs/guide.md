# Operating Switchyard

This guide is for an operator, or a chief working for one, who runs Switchyard from its command line. `switchyard guide` prints it. The [architecture overview](architecture.md) explains how the dispatcher works.

Switchyard's engineers turn a prepared GitHub issue into a PR, run implementation plans unattended on a plan branch, and review and revise PRs. It never merges into a repository's default branch. The operator reviews and merges that last PR.

If the operator has named you as the chief, start with [Handing off code changes](#handing-off-code-changes).

## Handing off code changes

This section is for the chief: the coding assistant in an interactive session that the operator has named as the chief. Where the repository's own instructions, such as `AGENTS.md`, define the role differently, those instructions govern.

You oversee the work for the operator:

- **Prepare and start work.** Create issues and plans, agree on them with the operator, and start them.
- **Monitor it.** Follow runs, plans and PRs in `switchyard status`, and act on [pauses](#when-work-pauses).
- **Test the result.** Try what a PR or plan delivers against its Done-when checks.
- **Report to the operator.** Say what's done, what you tested and what needs their judgment.

Hand code changes to Switchyard by default, through issues, plans and PRs. That includes fixes to PRs it works on. Write code yourself only when the operator instructs or approves it. When Switchyard can't make a change, for example because the repository isn't enabled or the change needs access its engineers don't have, tell the operator why and ask how to proceed.

You may also do infrastructure work and start deploys for the operator, within the rules in the repository's own instructions.

### Choose an issue run or a plan

- **Issue run:** the work fits one PR that the operator can review and test on its own. Start it with `switchyard issue start`. Give independent changes an issue each.
- **Plan:** the work needs several PRs that build on each other, or the operator wants to test it as a whole before any of it reaches the default branch. Write it with the [planning guide](planning.md), and start it with `switchyard plan start` once the operator has agreed to it and merged it.
- **A PR that already exists:** label it `switchyard` to have it reviewed and revised.

If an issue grows past one PR while you prepare it, make it a plan.

### Prepare an issue

An issue is ready when an Implementer can finish it without asking a question, and the operator has agreed to its Goal and Done-when checks. The Implementer gets the issue's description and the repository. It doesn't see your conversation with the operator, and the issue's comments aren't requirements.

1. Read the code the change touches, and find the decisions the work needs. Settle them with the operator now. An Implementer that meets an open decision stops, and the run pauses.
2. Write the description like a plan increment, with the `**Goal:**` and `**Done when:**` lines as shown. `issue start` looks for them.

   ```markdown
   **Goal:** One or two sentences about the outcome, not the design.

   **Done when:**

   - An observable check the operator could perform.
   - Three to six of these.

   **Out of scope:** Only things an engineer would plausibly be tempted to do.
   ```

   Put every decision and fact the Implementer needs in the description, or link to where it is in the repository. The [planning guide's rules](planning.md#rules) apply here too. Keep secrets out.

3. Show the operator the Goal and Done-when checks, and get their agreement. They're the requirements the PR is held to, so don't add or change one without asking, before or after the run starts.
4. Run `switchyard issue start OWNER/REPO#N`, and follow it in `switchyard status`. When it pauses, see [When work pauses](#when-work-pauses).

## Where it runs

Run `switchyard` on the dispatcher VM. The deploy installs it there as `/usr/local/bin/switchyard`, which runs as the `switchyard` user with the configuration at `/etc/switchyard/config.json`. Set `SWITCHYARD_CONFIG` to use another file. systemd runs `switchyard serve` as the `switchyard` service. The other commands work alongside it, through the same database.

`switchyard guide` and `switchyard help` need no configuration, database or credentials. Every other command reads the configuration and opens the database.

## Choosing engineers

`engineers` in the configuration names each engineer, a provider CLI, a model and the environment it runs in: `{"provider": "claude" | "codex" | "opencode", "model": "...", "effort": "...", "environment": "..."}`. `effort` is optional. `environments` names each engineer VM that turns run on, with its Rex server and optional limits: `maxConcurrentTurns`, `retentionDays` and `minFreeDiskGiB` set at the top level are the default for every environment, and an environment can set its own. The `reviewer` and `implementer` settings each name the engineer that runs that role:

```json
"environments": {
  "vm": { "rexServer": "ssh://user@engineer-host" }
},
"engineers": {
  "codex-high": { "provider": "codex", "model": "MODEL", "effort": "high", "environment": "vm" },
  "claude": { "provider": "claude", "model": "MODEL", "environment": "vm" }
},
"reviewer": "codex-high",
"implementer": "claude"
```

To try another model, add an engineer for it and point a role at it.

- `claude` and `codex` take the provider's own model names. `effort` goes to Claude Code as `--effort` and to Codex as its reasoning effort.
- `opencode` takes a model as `PROVIDER/MODEL`, which goes to `opencode run --model` unchanged. It can name any provider OpenCode knows on the engineer VM: a built-in one, such as `opencode/big-pickle`, or one that OpenCode's configuration or a plugin adds, such as a gateway serving Claude models. Run `opencode models` on the engineer VM to list them. `effort` becomes the model's variant, `PROVIDER/MODEL#EFFORT`, so use a variant the model has. Switchyard doesn't set up OpenCode's providers or credentials.

A configuration with an `opencode` model that has no `/`, with a role that names an engineer not in `engineers`, or with an engineer that names an environment not in `environments`, is rejected. Restart the service after changing these settings. Turns that are running keep the engineer and environment they started with. A running turn whose environment you removed counts as unknown and is retried in its engineer's current environment.

### For one run

`plan start` and `issue start` take `--reviewer NAME` and `--implementer NAME` to choose a configured engineer for one plan or issue run, without changing the configuration:

```sh
switchyard plan start cellgraph/switchyard docs/plans/010-guide.md --reviewer codex-high
```

A plan's choice applies to its increment PRs and its plan PR, and an issue run's choice to its PR. A role without a flag runs as the configured default when its turn starts, so changing the default and restarting the service applies to it. A name that isn't in `engineers` is refused, and the message lists the configured engineers.

To change the engineer for a running plan or issue run, run its `plan start` or `issue start` again with the flag. Later turns in that role run as the new engineer; a running turn keeps its own. A role without a flag keeps its earlier choice. If a chosen engineer is later removed from the configuration, the run's turns in that role fail and say so: choose another with the flag. Labeled PRs that no plan or issue run opened always use the defaults.

## Commands

| Command                                  | Reads or changes                                                            |
| ---------------------------------------- | --------------------------------------------------------------------------- |
| `switchyard guide`                       | Reads nothing                                                               |
| `switchyard help`                        | Reads nothing                                                               |
| `switchyard status [--json]`             | Reads the database and each environment's free disk and versions            |
| `switchyard reconcile`                   | Reads GitHub, and records what it read in the database                      |
| `switchyard check RELEASE`               | Reads GitHub and each environment, and records what it read in the database |
| `switchyard notify`                      | Sends a test notification through the configured channel                    |
| `switchyard resume OWNER/REPO#N`         | Changes the database only                                                   |
| `switchyard issue start OWNER/REPO#N`    | Reads GitHub, and changes the database                                      |
| `switchyard plan resume OWNER/REPO PATH` | Changes the database only                                                   |
| `switchyard plan stop OWNER/REPO PATH`   | Changes the database only                                                   |
| `switchyard plan start OWNER/REPO PATH`  | Changes GitHub: creates a branch                                            |
| `switchyard serve`                       | Changes GitHub: runs engineer turns, merges and comments                    |

Commands that change only the database take effect on GitHub through the next sweep of `serve`.

### `switchyard guide`

Prints this guide in Markdown.

### `switchyard help`

Prints the list of commands and points to this guide.

### `switchyard status [--json]`

Shows the deployed release, the GitHub rate limit, each environment's free disk, running turns, versions and last housekeeping run, when each enabled repository was last swept, each plan's progress, each issue run whose PR isn't open yet, and the state and turns of each PR Switchyard works on. `--json` prints the full report, including every turn, for scripts. See [Reading status](#reading-status).

### `switchyard reconcile`

Reads the open PRs of each enabled repository from GitHub once, records them as a sweep would, and prints `status`. It starts no turns, merges nothing and writes nothing to GitHub. It exits with status 1 if a repository couldn't be read, so it checks that the dispatcher reaches GitHub. The deploy runs it last.

### `switchyard check RELEASE`

Checks a deployed dispatcher against `RELEASE`, a version tag such as `v0.2.0`. It reads the enabled repositories as `reconcile` does, prints `status`, and exits with status 1, naming each problem, if the dispatcher doesn't run `RELEASE`, a repository couldn't be read, the engineer VM couldn't be reached through Rex, or the engineer VM's Rex, Claude Code, Codex or OpenCode version differs from the release's pins. Re-provision the engineer VM with `scripts/provision-engineer` from a checkout of the release to fix the last. `scripts/check HOST RELEASE` runs it over SSH after a deploy. [Releases](releases.md) says how to cut and deploy one.

### `switchyard notify`

Sends a test notification through the configured [channel](#direct-notifications). It fails with the channel's error when the message isn't delivered, and when direct notifications are off. Run it after changing `notifications`.

### `switchyard resume OWNER/REPO#N`

Continues a paused PR workflow, with fresh review, revision and retry counts. `N` is the PR number, such as `cellgraph/switchyard#42`. It fails unless the PR is open in an enabled repository and Switchyard works on it. The next sweep takes the PR's next step.

### `switchyard issue start OWNER/REPO#N [--reviewer NAME] [--implementer NAME]`

Runs an open issue: an Implementer opens a PR from `issue/N` against the default branch, labeled `switchyard`, whose description closes the issue when it merges. From then on it's an ordinary opt-in PR, reviewed and revised against the issue's Goal and Done-when checks, and the operator merges it. The command refuses, and says what's missing, unless the issue is open and its description has a `**Goal:**` line, then `**Done when:**` and a list of checks. [Prepare an issue](#prepare-an-issue) says how to write one.

`status` shows the run until its PR is open, and then shows the PR. Run `issue start` again to continue a paused run, with fresh retry counts. Without a flag, it refuses if the run isn't paused or its PR is open. With `--reviewer` or `--implementer`, it changes the run's engineers, as [Choosing engineers for one run](#for-one-run) says, even then. Closing the issue before its PR is open ends the run.

### `switchyard plan start OWNER/REPO PATH [--reviewer NAME] [--implementer NAME]`

Starts a plan. `PATH` is the plan file on the default branch, such as `docs/plans/010-guide.md`, written in the [planning guide](planning.md) format. The command checks that the file has a `### 1. Title` increment, then creates `plan/NAME` from the default branch's head, where `NAME` is the file name without `.md`. The next sweep starts increment 1.

`--reviewer` and `--implementer` choose the plan's engineers, as [Choosing engineers for one run](#for-one-run) says. While the plan runs, running it with either flag changes that role's engineer for later turns and does nothing else.

Without a flag, it refuses if the plan is already running. Leave its branch alone then: the running plan uses it. It also refuses if `plan/NAME` exists on GitHub while the plan isn't running, left by an earlier run or a failed start. Only in that case, delete the branch with `git push origin --delete plan/NAME` and run the command again.

### `switchyard plan resume OWNER/REPO PATH`

Continues a paused plan, with fresh retry counts. `PATH` is the same path `plan start` took.

### `switchyard plan stop OWNER/REPO PATH`

Stops running a plan and its running turn. The plan branch and its PRs stay on GitHub. They become ordinary PRs: labeled `switchyard`, they're reviewed and revised but never merged; unlabeled, they get no turns.

### `switchyard serve`

Sweeps the enabled repositories every `sweepIntervalSeconds`. Each sweep reads the open PRs, runs Reviewer and Implementer turns on the engineer VM, starts issue runs, merges ready increment PRs into their plan branches, starts the next increment, opens a plan's PR to the default branch when its last increment has merged, comments on PRs that need the operator, and sends [direct notifications](#direct-notifications) unless they're off. When a sweep moves work forward, such as settling or starting a turn or merging an increment, the next one starts at once, up to 5 in a row, so handoffs don't wait out the interval. Each sweep logs a `swept` line whose `changed` field says whether it did. The `switchyard` service runs it. Don't run a second one. `serve` reads the configuration only at startup, so restart the service after changing it.

## What Switchyard works on

In each enabled repository, Switchyard works on its own plans' increment PRs and plan PRs, and on other PRs from the same repository that carry the `switchyard` label, which include the PRs its issue runs open. Other PRs get no turns and don't appear in `status`. Drafts wait until they're marked ready. Closing an opt-in PR, or removing its label, ends its workflow. A plan's PRs belong to the plan: see [When work pauses](#when-work-pauses) for how to end them. [Setting up Switchyard](setup.md#4-enable-a-repository) says what a repository needs first.

For each PR, a Reviewer engineer reviews every new head. When the review has findings, an Implementer engineer fixes them or replies with reasons, and the Reviewer reviews again. The Implementer also fixes failed checks. A PR is ready when the latest engineer review of its head is clean and no check on that head failed. A ready increment PR merges into its plan branch. A ready opt-in PR or plan PR waits for the operator, who is notified.

## Reading status

```
Release: v0.2.0 at 3f2a9c1e7b4d
GitHub API: 4870 of 5000 requests left until Dec 5, 3:00 PM CST
Environment vm: 1 of 2 turns running, 41.2 GiB free
Environment vm versions: Rex 1.0.1-preview.1, Claude Code 2.1.335, Codex 0.173.0, OpenCode 2.6.6
Environment vm retention (14 days): Dec 5, 2:05 PM CST removed 3 turn directories and 2 Codex and OpenCode sessions
cellgraph/switchyard: swept Dec 5, 2:15 PM CST
  plan docs/plans/010-guide.md on plan/010-guide: increment 2: increment PR open, #51
    last turn: claude as implementer: succeeded, done
  issue #57: paused: blocked
    last turn: claude as implementer: succeeded, blocked
    blocked: The issue doesn't say which time zone the report uses.
  #51 at 3f2a9c1: reviewer running, 3 turns
    last turn: codex-high as reviewer: running
  #48 at 9b07d2e: paused: allowance, 12 turns
    last turn: claude as implementer: unknown — Timed out after 45 minutes
```

- **Release** is the version tag, or for an untagged commit how far it is from the last tag, and the commit that the dispatcher runs. `none recorded` means `scripts/deploy` didn't install this copy.
- **GitHub API** is the shared rate limit of the dispatcher and the engineers.
  Each environment has three lines:

- **Environment NAME** is how many of its `maxConcurrentTurns` are running, and its engineer VM's free disk, measured when `status` runs. `free disk unknown` means the dispatcher couldn't reach the engineer VM through Rex.
- **versions** are those of the engineer VM's running Rex server and its Claude Code, Codex and OpenCode CLIs. `differ from the release's pins` names each one that isn't the version pinned in the release's `scripts/versions`: re-provision the engineer VM from a checkout of the release. `unknown` means the dispatcher couldn't reach the engineer VM through Rex.
- **retention** is the last housekeeping run on the engineer VM, with the environment's `retentionDays`: the turn directories, Codex sessions and turns' OpenCode sessions it removed, and its failure, if any. Claude Code removes its own sessions after `CLAUDE_RETENTION_DAYS`, set when the engineer VM is provisioned. The next sweep retries a failure.
- Each **repository** line shows its last sweep. `never swept` means `serve` hasn't read it since it was enabled. `failed:` gives the error of the last read.
- Each **plan** line shows the plan file, its branch, its state, and its current PR.
- Each **issue** line shows an issue run whose PR isn't open yet, and its state. `blocked:` below it gives the engineer's reason.
- Each **PR** line shows its number, `(draft)` for a draft, its head commit, its state, and how many turns it has had.
- **chosen engineers** below a plan, an issue run, or the PR an issue run opened gives the engineers chosen for the run with `--reviewer` and `--implementer` that differ from the defaults.
- **last turn** gives the latest turn: the engineer that ran it, its role, its state and outcome, and its error, if it had one.

A plan's state is `increment N:` followed by what it's doing:

| Plan state                                  | Meaning                                                                                  |
| ------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `started` or `resumed`                      | Waiting for the next sweep                                                               |
| `increment N: implementer running`          | An Implementer is opening increment N's PR                                               |
| `increment N: increment PR open`            | Increment N's PR is going through review. Its line below shows its progress              |
| `increment N: turn slots full in ENV`       | Waiting for a free turn slot in the Implementer's environment ENV (`maxConcurrentTurns`) |
| `ready for review`                          | Every increment merged. The plan PR is open for the operator                             |
| `paused: escalated`, `blocked` or `retries` | Waiting for the operator. See [When work pauses](#when-work-pauses)                      |

An issue run's state is one of these until its PR is open. Then the run leaves the list, and the PR has its own line:

| Issue run state                             | Meaning                                                             |
| ------------------------------------------- | ------------------------------------------------------------------- |
| `started` or `resumed`                      | Waiting for the next sweep                                          |
| `implementer running`                       | An Implementer is opening the issue's PR                            |
| `turn slots full in ENV`                    | Waiting for a free turn slot in ENV                                 |
| `paused: blocked`, `escalated` or `retries` | Waiting for the operator. See [When work pauses](#when-work-pauses) |

A PR's state is one of:

| PR state                                                 | Meaning                                                                         |
| -------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `new` or `resumed`                                       | Waiting for the next sweep                                                      |
| `reviewer running` or `implementer running`              | A turn is running                                                               |
| `turn slots full in ENV`                                 | Waiting for a free turn slot in ENV                                             |
| `draft`                                                  | Waiting until the PR is marked ready                                            |
| `ready`                                                  | Clean review and no failed checks. Waiting for the operator to merge            |
| `merged`                                                 | An increment PR merged into its plan branch                                     |
| `merge refused: …`                                       | GitHub refused the merge, often for required checks. The next sweep tries again |
| `paused: escalated`, `allowance`, `blocked` or `retries` | Waiting for the operator. See [When work pauses](#when-work-pauses)             |

A failed or timed-out turn is retried on the next sweep, up to `maxAttempts` times. The state and last turn show the latest attempt. Use `status --json` to see every turn, with its role, engineer, reason, attempt, outcome, the engineer's summary and error.

## When work pauses

Switchyard pauses a PR workflow, a plan or an issue run when it needs the operator's judgment, and notifies the operator. For a PR, it also comments on the PR, mentioning `operatorLogin` and saying what the PR needs. A paused plan or issue run has no PR to comment on. Read its last turn in `status --json`: its `summary` says why the engineer stopped. `status` also shows that reason for a blocked issue run. Nothing happens on paused work until it's resumed or ended.

| Pause       | What happened                                                                                                               | What to do                                                                                                                                                               |
| ----------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `escalated` | The Implementer escalated a review finding instead of fixing it, or a plan or issue turn escalated                          | Decide the finding on the PR, or update the plan on the default branch or the issue's description, then resume                                                           |
| `blocked`   | An engineer reported it can't go on. The PR comment, or the last turn's `summary` for a plan or issue run, gives its reason | Resolve what blocks it, such as a missing decision, an access problem, or a plan or issue description to change, then resume                                             |
| `retries`   | A turn failed, timed out or ended without its result on every attempt                                                       | Read the error in `status` or `status --json`. Fix its cause, such as the engineer VM, a provider login or GitHub access, then resume                                    |
| `allowance` | Review and revision used up `maxReviews` or `maxRevisions` before a clean review with no failed checks                      | Read the latest review and the checks on the PR's head. Push a fix or answer the findings, then resume to continue with fresh counts. To end the work instead, see below |

Resume a PR with `switchyard resume OWNER/REPO#N`, a plan with `switchyard plan resume OWNER/REPO PATH`, and an issue run with `switchyard issue start OWNER/REPO#N`, where `N` is the issue's number. Once an issue run's PR is open, pauses belong to the PR, so resume that with the PR's number. An issue run reads the issue's description each time a turn starts, so put a decision there, not in a comment. A plan reads its plan file from the default branch each time an increment starts, so a change merged there applies when the increment starts again.

To end work instead of resuming it, close an opt-in PR or remove its `switchyard` label. For an issue run whose PR isn't open yet, close the issue. For a plan, run `switchyard plan stop OWNER/REPO PATH` first, then close its PRs if you don't want them. Closing a plan's increment PR while the plan runs starts that increment again with a new PR, and removing its label doesn't stop it. To run a plan again from the start, stop it, close its PRs, delete its branch with `git push origin --delete plan/NAME`, and run `plan start` again.

## Direct notifications

Switchyard sends each pause and each of the [other notices](#other-notices) through the channel that `notifications` names: exe.dev, Telegram or Slack. Each message gives the headline, the local time, the repository and PR or plan, and a link to it. A failed delivery is tried again on the next sweep. `switchyard notify` sends a test message. [Setting up Switchyard](setup.md#notification-channels) says how to set up each channel. Set `"notifications": false` in the dispatcher configuration and restart the service to turn this off. Comments on PRs stay the same, so GitHub still tells you about PRs that need you. A paused plan, a paused issue run without a PR, and low disk space in an environment have no PR to comment on, so check `switchyard status` for them. After you turn notifications on again, the next sweep sends those for pauses and notices that still apply.

## Other notices

- **Plan ready for review:** every increment merged into the plan branch, and Switchyard opened a PR from it to the default branch. That PR is reviewed like any other and gathers the engineers' notes for the operator in its description. Review and test the plan, and merge it when you're satisfied. Switchyard never merges it. The plan ends when that PR closes.
- **Ready to merge:** an opt-in PR, such as one from an issue run, has a clean engineer review and no failed checks. Review it and merge it when you're satisfied.
- **Environment NAME disk space low:** free disk on that environment's engineer VM fell below its `minFreeDiskGiB`. Free space there, or lower its `retentionDays`.
