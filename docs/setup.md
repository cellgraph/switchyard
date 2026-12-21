# Setting up Switchyard

This guide sets up Switchyard and enables a repository for it. It's written for the operator, or for a chief working for one. The chief does each step marked **Chief**. For a step marked **Operator**, it stops, tells the operator what to do, and asks for the values it needs to go on. Skip what's already done, and check each step before moving on.

Keep the configuration and the engineer VM's environment file with your environment, outside this repository.

## Requirements

- **Two Ubuntu VMs** with systemd, x86_64 or arm64, reachable over SSH with passwordless sudo. The **dispatcher VM** runs Switchyard and its SQLite database. The **engineer VM** runs engineer turns. Treat it as disposable: engineers run there without permission prompts.
- **A container runtime on the engineer VM, if a repository's checks run services in containers.** Switchyard installs no container runtime. Install one that the engineer VM's account can use, such as Docker. Switchyard removes a turn's clones and temporary files when the turn ends, but not containers, volumes or images: they belong to the repository and the engineer VM's owner, so clean them up as the repository's instructions or your own maintenance say.
- **GitHub access that adds credentials outside the VMs.** Neither VM holds a GitHub token. The engineer VM needs a base URL that `git` uses in place of `https://github.com/` and a host for `gh`. The dispatcher needs a GitHub REST API URL. Both act as one GitHub App installation with read-write access to each enabled repository, and engineer reviews appear under one GitHub login.
- **A notification channel:** exe.dev, Telegram or Slack, reached through an integration that holds its secret, as [Notification channels](#notification-channels) describes. It's optional: you can turn direct notifications off.
- **A Claude Code or Codex subscription**, or both, for the engineer VM to log in with, or models that OpenCode reaches on the engineer VM.
- **A workstation** running Linux with bash, git, SSH access to both VMs, and the Rex CLI, which registers the engineer VM's Rex server. Use a checkout of a release tag, as [Releases](releases.md) describes.

## 1. Create the VMs and GitHub access

**Operator.** Create both VMs and the GitHub access for them. These belong to your environment, so Switchyard has no scripts for them. Give the chief:

- the SSH destinations of both VMs, such as `user@host`
- the engineer VM's `git` base URL and `gh` host
- the dispatcher's GitHub API URL
- the GitHub login engineer reviews appear under, and your own login
- the [notification channel](#notification-channels) and its URL, and for Telegram the chat, or that you want direct notifications off

## 2. Provision the engineer VM

**Chief.** Write an environment file and a Markdown file of global engineer instructions next to it. The instructions say anything every engineer on this VM needs, such as how it reaches GitHub. They're installed as `~/.codex/AGENTS.md`, `~/.config/opencode/AGENTS.md` and `~/.claude/CLAUDE.md`.

```sh
GIT_URL=https://git-proxy.example/      # replaces https://github.com/ for git
GH_HOST=github-proxy.example            # the host gh talks to
GIT_USER_NAME="Switchyard Engineer"
GIT_USER_EMAIL=engineer@example.com
CLAUDE_RETENTION_DAYS=14                # days Claude Code keeps its sessions
ENGINEER_INSTRUCTIONS=engineer-instructions.md
```

Then run `scripts/provision-engineer ENGINEER_HOST ENV_FILE`. It installs the pinned Node.js, Rex, Claude Code, Codex and OpenCode, points `git` and `gh` at GitHub, and starts the engineer VM's Rex server. It's safe to run again.

**Operator.** Log in to each provider you'll use, once, on the engineer VM: run `claude`, and `codex login`. Logins are interactive and use your subscriptions. For OpenCode, set up its providers and credentials with `opencode auth`, OpenCode's configuration or its plugins; `opencode models` lists the models it can use.

## 3. Deploy the dispatcher

**Chief.** Write the dispatcher configuration. `repositories` can start empty. Step 4 adds each one.

```json
{
  "githubApiUrl": "https://github-api-proxy.example",
  "notifications": { "channel": "exe", "url": "https://notify.example/switchyard" },
  "repositories": [],
  "sweepIntervalSeconds": 60,
  "databasePath": "/var/lib/switchyard/switchyard.db",
  "engineerLogin": "engineer-app[bot]",
  "operatorLogin": "your-login",
  "timeZone": "America/Chicago",
  "environments": {
    "vm": { "rexServer": "ssh://user@engineer-host" }
  },
  "engineers": {
    "codex-high": { "provider": "codex", "model": "MODEL", "effort": "high", "environment": "vm" },
    "claude": { "provider": "claude", "model": "MODEL", "environment": "vm" }
  },
  "reviewer": "codex-high",
  "implementer": "claude"
}
```

`environments` names each engineer VM that turns run on, by its Rex server. `engineers` names each provider CLI and model that turns can run, and the environment each runs in, and `reviewer` and `implementer` each name the engineer that runs that role. The [operating guide](guide.md#choosing-engineers) says how to choose them.

`notifications` names the [channel](#notification-channels) for direct notifications. To turn them off, set `"notifications": false`. Comments on PRs still mention `operatorLogin`, but paused plans and issue runs, which have no PR yet, and low disk on the engineer VM show only in `switchyard status`.

The [architecture overview](architecture.md#configuration) lists every setting and the optional limits.

Then run `scripts/deploy DISPATCHER_HOST RELEASE CONFIG_JSON`. It installs the release, writes the configuration to `/etc/switchyard/config.json` and starts the `switchyard` service. It prints the dispatcher's SSH key. Add that key to `~/.ssh/authorized_keys` of the account on each environment's engineer VM, so the dispatcher reaches its Rex server. If you can't reach the engineer VM, ask the operator to add it.

Check with `scripts/check DISPATCHER_HOST RELEASE`. With notifications on, also run `switchyard notify` on the dispatcher VM: it fails with the channel's error unless the test message arrives. It fails, naming the problem, unless the dispatcher runs the release, reads every enabled repository, and reaches each environment at the release's pinned versions.

## 4. Enable a repository

Repeat this for each repository. The `gh` commands need admin access to the repository. If they're refused, give the operator the setting to change instead.

**Operator.** Give the GitHub App installation from step 1 read-write access to the repository.

**Chief.**

- **Protect the default branch.** This ruleset lets the operator merge pull requests, and keeps the integration that engineers and the dispatcher share from pushing to or merging into the default branch. Don't add that integration to its bypass list: the ruleset is what keeps Switchyard off the default branch ([ADR-0009](adr/0009-dispatcher-writes-and-repository-rules.md)).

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
- **Say how engineers set up the repository's tools.** The engineer VM installs no repository's tools. The repository's own instructions, such as `AGENTS.md` or `CLAUDE.md`, say how to install its toolchain and which checks to run. The engineer VM is the engineers' sandbox. Anything on it is theirs to install, run or break: tools, databases, containers, a browser, the whole system. Outside it they have GitHub and the public internet, and nothing else: none of the repository's deployed environments, their databases, or its cloud accounts. A check that still can't run on the engineer VM is left to CI, with a note for the operator saying which check and why. If they don't say this yet, open a PR that adds it, for the operator to merge.
- **Add the repository** to `repositories` in the configuration, deploy the same release again and run `scripts/check`. `serve` reads the configuration only at startup, and the deploy restarts it.

Switchyard works on PRs from branches in the same repository, not forks. Plans go on the default branch, in the [planning guide](planning.md) format.

Optional:

- **CI.** Engineers fix failed checks. Pending or absent checks don't hold a PR back.
- **A ruleset requiring checks on `plan/**` branches.** Without it, an increment PR can merge before its CI finishes. With it, GitHub refuses the merge until checks pass, and the dispatcher tries again on a later sweep.
- **Docs engineers read**, such as a review guide or ADRs. Turn prompts carry the blocking rule and the engineers' boundaries themselves.

## 5. Try it

**Operator.** Label a small PR `switchyard`. Within a few sweeps, `switchyard status` on the dispatcher VM shows a Reviewer turn, and an engineer review appears on the PR. The [operating guide](guide.md) explains the rest, including how to start a plan.

## Notification channels

Switchyard holds no channel secrets ([ADR-0010](adr/0010-notification-channels.md)). Each channel's `url` points at an integration that stores the secret and adds it to the request. With exe.dev, create the integration and attach it to the dispatcher VM, such as with `integrations attach NAME vm:DISPATCHER_VM`, so the dispatcher reaches it at `https://NAME.int.exe.xyz`. Then run `switchyard notify` on the dispatcher VM to check it.

- **exe.dev.** Notifications go to the operator's exe.dev app. Install the app from the App Store and sign in with the account that owns the dispatcher VM. exe.dev serves the app's notifications through its `notify` integration at `https://notify.int.exe.xyz`. Check with `ssh exe.dev integrations list` that `notify` is attached to the dispatcher VM, attach it with `ssh exe.dev integrations attach notify vm:DISPATCHER_VM` if it isn't, and configure `{"channel": "exe", "url": "https://notify.int.exe.xyz/"}`. Any endpoint that accepts a `POST` of JSON `{"title", "body", "url"}` and answers with a 2xx status works too.
- **Telegram.** Create a bot with @BotFather, add it to the chat that should get notifications, and find the chat's ID with the Bot API's `getUpdates`, or use `@channelusername` for a public channel. Add exe.dev's `telegram` integration with the bot's token, for example from `https://exe.dev/integrations/add?service=telegram&attach=vm:DISPATCHER_VM`. It adds the token itself, so configure `{"channel": "telegram", "url": "https://NAME.int.exe.xyz", "chatId": CHAT_ID}`. Switchyard calls `sendMessage` at `url/sendMessage`.
- **Slack.** Create a Slack incoming webhook for the channel, or let exe.dev create one with `integrations setup slack`. To add an existing webhook, run `ssh exe.dev integrations add slack --name NAME --webhook-url WEBHOOK_URL --attach vm:DISPATCHER_VM`. Configure `{"channel": "slack", "url": "https://NAME.int.exe.xyz/"}`. exe.dev limits Slack messages to 5 a minute.
