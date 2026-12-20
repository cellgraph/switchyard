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

### Next release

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

## Deploying a release

From a checkout of the release, on any Linux machine with bash, git and SSH access to the dispatcher VM:

```sh
git checkout v0.2.0
scripts/deploy DISPATCHER_HOST v0.2.0 config.json
scripts/check DISPATCHER_HOST v0.2.0
```

Neither script asks anything. `scripts/check` fails unless the dispatcher's service is running, it runs the release, reads every enabled repository, and reaches the engineer VM with the release's pinned Rex, Claude Code and Codex versions. A deploy doesn't change the engineer VM. When the check says the engineer VM's versions differ from the release's pins, re-provision it from the same checkout with `scripts/provision-engineer`, then run the check again.
