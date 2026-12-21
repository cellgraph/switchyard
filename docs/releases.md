# Releases

A Switchyard release is a version tag, such as `v0.2.0`, on a commit of the default branch. It carries the versions it was tested with: Node.js in `.node-version`, and Rex, Claude Code and Codex in `scripts/versions`. The deploy and provisioning scripts install those versions, so a release deploys the same way every time.

## Cutting a release

1. Change pins on the default branch through a pull request, like any other change. The turn parsers depend on the provider CLIs' output, so run the [smoke test](architecture.md#scripts) with the new versions first.
2. Tag the default branch's commit and push the tag:

   ```sh
   git fetch origin
   git tag -a v0.2.0 -m "Switchyard v0.2.0" origin/main
   git push origin v0.2.0
   ```

Don't move or delete a pushed tag. Cut a new release instead.

## Release notes

What changes for an operator upgrading to the next release. When you cut it, title this section's entry with its tag.

### v0.7.3

**Turns clean up their temporary files.** Each turn runs with `TMPDIR` set to a `tmp` directory inside its turn directory, so the temporary files it and its tools create there are removed with its clones when the turn ends, whether it succeeded, failed or timed out. Programs that ignore `TMPDIR` still use `/tmp`. Switchyard doesn't remove containers, volumes or images that turns create: they belong to the repository and the engineer VM's owner. The pinned versions, the configuration and the database don't change, so the engineer VM needs no re-provisioning.

### v0.7.2

**OpenCode 2.6.6.** The engineer VM's pinned OpenCode moves from 2.4.3 to 2.6.6. The turn command, the output parser and session cleanup work with it unchanged. Re-provision the engineer VM from this release with `scripts/provision-engineer` before or right after deploying it, or the dispatcher's version check reports that the VM's OpenCode differs from the pin. The configuration and the database don't change.

### v0.7.1

**The engineer VM is the engineers' sandbox.** The turn prompts say that anything on the engineer VM is the engineers' to install, run or break, such as a database in a container, a browser or the whole system, and that outside it they have GitHub and the public internet and nothing else. They no longer tell engineers to leave a check that needs a database service to CI. Switchyard installs no container runtime: if a repository's checks run services in containers, give the engineer VM one that its account can use, such as Docker. A repository whose instructions leave such checks to CI can now say how to run their services instead. The configuration and the database don't change.

### v0.7.0

**Named engineers.** `engineers` in the configuration maps names to engineers, and `reviewer` and `implementer` each name one. A configuration in the earlier form is refused. To convert one, move each role's engineer into `engineers` under a name of your choice, and set the role to that name:

```json
"reviewer": { "provider": "codex", "model": "MODEL", "effort": "high" },
"implementer": { "provider": "claude", "model": "MODEL" }
```

becomes

```json
"engineers": {
  "codex-high": { "provider": "codex", "model": "MODEL", "effort": "high" },
  "claude": { "provider": "claude", "model": "MODEL" }
},
"reviewer": "codex-high",
"implementer": "claude"
```

Both roles may name the same engineer. The database's schema changes, so the first start of this release empties it, and the dispatcher forgets the plans, issue runs and turns in progress. Deploy it when none are running. Labeled PRs are read again from GitHub on the next sweep.

**Engineers for a run.** `plan start` and `issue start` take `--reviewer NAME` and `--implementer NAME` to choose engineers for one run. The configuration doesn't change.

**Named execution environments.** `environments` in the configuration maps names to engineer VMs, replacing `engineerRexServer`, and each engineer names the environment it runs in. A configuration with `engineerRexServer` is refused. To convert one, move the Rex server into an environment under a name of your choice, and add that name to each engineer:

```json
"engineerRexServer": "ssh://user@engineer-host",
"engineers": {
  "claude": { "provider": "claude", "model": "MODEL" }
}
```

becomes

```json
"environments": {
  "vm": { "rexServer": "ssh://user@engineer-host" }
},
"engineers": {
  "claude": { "provider": "claude", "model": "MODEL", "environment": "vm" }
}
```

`maxConcurrentTurns`, `retentionDays` and `minFreeDiskGiB` now apply to each environment. Left at the top level, they're the default for every environment, so a converted configuration keeps its limits. An environment can set its own, such as `{"rexServer": "...", "maxConcurrentTurns": 4}`. `status` names each environment in its free disk, versions and retention lines, which now start with `Environment NAME`, and the low-disk notification names the environment. The database's schema changes again, so the first start of this release empties it, as above.

**Notification channels.** `notifications` names the channel for direct notifications, exe.dev, Telegram or Slack, and replaces `notifyUrl`. A configuration with `notifyUrl`, or without `notifications`, is refused. To convert one, move the URL into an `exe` channel:

```json
"notifyUrl": "https://notify.example/switchyard"
```

becomes

```json
"notifications": { "channel": "exe", "url": "https://notify.example/switchyard" }
```

`"notifications": false` stays as it was, and `"notifications": true` becomes the channel above. [Setting up Switchyard](setup.md#notification-channels) describes the Telegram and Slack channels. `switchyard notify` sends a test notification through the configured channel.

## Deploying a release

From a checkout of the release, on any Linux machine with bash, git and SSH access to the dispatcher VM:

```sh
git checkout v0.2.0
scripts/deploy DISPATCHER_HOST v0.2.0 config.json
scripts/check DISPATCHER_HOST v0.2.0
```

Neither script asks anything. `scripts/check` fails unless the dispatcher's service is running, it runs the release, reads every enabled repository, and reaches the engineer VM with the release's pinned Rex, Claude Code and Codex versions. A deploy doesn't change the engineer VM. When the check says the engineer VM's versions differ from the release's pins, re-provision it from the same checkout with `scripts/provision-engineer`, then run the check again.
