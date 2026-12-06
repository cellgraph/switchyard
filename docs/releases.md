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

## Deploying a release

From a checkout of the release, on any Linux machine with bash, git and SSH access to the controller VM:

```sh
git checkout v0.2.0
scripts/deploy CONTROLLER_HOST v0.2.0 config.json
scripts/check CONTROLLER_HOST v0.2.0
```

Neither script asks anything. `scripts/check` fails unless the controller's service is running, it runs the release, reads every enabled repository, and reaches the agent VM with the release's pinned Rex, Claude Code and Codex versions. A deploy doesn't change the agent VM. When the check says the agent VM's versions differ from the release's pins, re-provision it from the same checkout with `scripts/provision-agent`, then run the check again.
