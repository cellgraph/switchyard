# Setting up Switchyard

This guide sets up Switchyard and enables a repository for it. It's written for the operator, or for an agent working for one. An agent does each step marked **Agent**. For a step marked **Operator**, it stops, tells the operator what to do, and asks for the values it needs to go on. Skip what's already done, and check each step before moving on.

Keep the configuration and the agent VM's environment file with your environment, outside this repository.

## Requirements

- **Two Ubuntu VMs** with systemd, x86_64 or arm64, reachable over SSH with passwordless sudo. The **controller VM** runs Switchyard and its SQLite database. The **agent VM** runs agent turns. Treat it as disposable: agents run there without permission prompts.
- **GitHub access that adds credentials outside the VMs.** Neither VM holds a GitHub token. The agent VM needs a base URL that `git` uses in place of `https://github.com/` and a host for `gh`. The controller needs a GitHub REST API URL. Both act as one GitHub App installation with read-write access to each enabled repository, and agent reviews appear under one GitHub login.
- **A notification endpoint** that accepts a `POST` of JSON `{"title", "body", "url"}` and answers with a 2xx status. It's optional: you can [turn direct notifications off](#3-deploy-the-controller).
- **A Claude Code or Codex subscription**, or both, for the agent VM to log in with, or models that OpenCode reaches on the agent VM.
- **A workstation** running Linux with bash, git, SSH access to both VMs, and the Rex CLI, which registers the agent VM's Rex server. Use a checkout of a release tag, as [Releases](releases.md) describes.

## 1. Create the VMs and GitHub access

**Operator.** Create both VMs and the GitHub access for them. These belong to your environment, so Switchyard has no scripts for them. Give the agent:

- the SSH destinations of both VMs, such as `user@host`
- the agent VM's `git` base URL and `gh` host
- the controller's GitHub API URL
- the GitHub login agent reviews appear under, and your own login
- the notification URL, or that you want direct notifications off

## 2. Provision the agent VM

**Agent.** Write an environment file and a Markdown file of global agent instructions next to it. The instructions say anything every agent on this VM needs, such as how it reaches GitHub. They're installed as `~/.codex/AGENTS.md`, `~/.config/opencode/AGENTS.md` and `~/.claude/CLAUDE.md`.

```sh
GIT_URL=https://git-proxy.example/      # replaces https://github.com/ for git
GH_HOST=github-proxy.example            # the host gh talks to
GIT_USER_NAME="Switchyard Agent"
GIT_USER_EMAIL=agent@example.com
CLAUDE_RETENTION_DAYS=14                # days Claude Code keeps its sessions
AGENT_INSTRUCTIONS=agent-instructions.md
```

Then run `scripts/provision-agent AGENT_HOST ENV_FILE`. It installs the pinned Node.js, Rex, Claude Code, Codex and OpenCode, points `git` and `gh` at GitHub, and starts the agent's Rex server. It's safe to run again.

**Operator.** Log in to each provider you'll use, once, on the agent VM: run `claude`, and `codex login`. Logins are interactive and use your subscriptions. For OpenCode, set up its providers and credentials with `opencode auth`, OpenCode's configuration or its plugins; `opencode models` lists the models it can use.

## 3. Deploy the controller

**Agent.** Write the controller configuration. `repositories` can start empty. Step 4 adds each one.

```json
{
  "githubApiUrl": "https://github-api-proxy.example",
  "notifyUrl": "https://notify.example/switchyard",
  "repositories": [],
  "sweepIntervalSeconds": 60,
  "databasePath": "/var/lib/switchyard/switchyard.db",
  "agentRexServer": "ssh://user@agent-host",
  "agentLogin": "agent-app[bot]",
  "operatorLogin": "your-login",
  "timeZone": "America/Chicago",
  "reviewer": { "provider": "codex", "model": "MODEL", "effort": "high" },
  "implementer": { "provider": "claude", "model": "MODEL" }
}
```

Direct notifications are on by default. To turn them off, set `"notifications": false`. Then `notifyUrl` isn't needed. Comments on PRs still mention `operatorLogin`, but paused plans and issue runs, which have no PR yet, and low disk on the agent VM show only in `switchyard status`.

The [architecture overview](architecture.md#configuration) lists every setting and the optional limits.

Then run `scripts/deploy CONTROLLER_HOST RELEASE CONFIG_JSON`. It installs the release, writes the configuration to `/etc/switchyard/config.json` and starts the `switchyard` service. It prints the controller's SSH key. Add that key to `~/.ssh/authorized_keys` of the agent VM's account, so the controller reaches its Rex server. If you can't reach the agent VM, ask the operator to add it.

Check with `scripts/check CONTROLLER_HOST RELEASE`. It fails, naming the problem, unless the controller runs the release, reads every enabled repository, and reaches the agent VM at the release's pinned versions.

## 4. Enable a repository

Repeat this for each repository. The `gh` commands need admin access to the repository. If they're refused, give the operator the setting to change instead.

**Operator.** Give the GitHub App installation from step 1 read-write access to the repository.

**Agent.**

- **Protect the default branch.** This ruleset lets the operator merge pull requests, and keeps the integration that agents and the controller share from pushing to or merging into the default branch. Don't add that integration to its bypass list: the ruleset is what keeps Switchyard off the default branch ([ADR-0009](adr/0009-controller-writes-and-repository-rules.md)).

  ```sh
  gh api -X POST repos/OWNER/REPO/rulesets --input - <<'EOF'
  {
    "name": "default-branch",
    "target": "branch",
    "enforcement": "active",
    "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
    "rules": [{ "type": "update" }],
    "bypass_actors": [{ "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "pull_request" }]
  }
  EOF
  ```

- **Allow the merge method.** Increment PRs merge into plan branches with `mergeMethod`, squash by default. `gh repo view OWNER/REPO --json squashMergeAllowed` shows whether it's allowed, and `gh repo edit OWNER/REPO --enable-squash-merge` allows it.
- **Create the label** the operator puts on a PR to have Switchyard work on it: `gh label create switchyard -R OWNER/REPO --color 5319E7 --description "Switchyard reviews and revises this PR"`.
- **Say how agents set up the repository's tools.** The agent VM installs no repository's tools. The repository's agent instructions, such as `AGENTS.md` or `CLAUDE.md`, say how to install its toolchain and which checks to run. A check that can't run on the agent VM, such as one that needs a database service, is left to CI. If they don't say this yet, open a PR that adds it, for the operator to merge.
- **Add the repository** to `repositories` in the configuration, deploy the same release again and run `scripts/check`. `serve` reads the configuration only at startup, and the deploy restarts it.

Switchyard works on PRs from branches in the same repository, not forks. Plans go on the default branch, in the [planning guide](planning.md) format.

Optional:

- **CI.** Agents fix failed checks. Pending or absent checks don't hold a PR back.
- **A ruleset requiring checks on `plan/**` branches.** Without it, an increment PR can merge before its CI finishes. With it, GitHub refuses the merge until checks pass, and the controller tries again on a later sweep.
- **Docs agents read**, such as a review guide or ADRs. Turn prompts carry the blocking rule and the agents' boundaries themselves.

## 5. Try it

**Operator.** Label a small PR `switchyard`. Within a few sweeps, `switchyard status` on the controller VM shows a Reviewer turn, and an agent review appears on the PR. The [operating guide](guide.md) explains the rest, including how to start a plan.
