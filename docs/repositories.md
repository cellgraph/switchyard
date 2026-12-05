# Enabling a repository

To enable a repository, set it up as below, then add `OWNER/REPO` to `repositories` in the [configuration](architecture.md#configuration) and restart `serve`, which reads the configuration only at startup.

## Required

- **A ruleset on the default branch.** Set its enforcement status to _Active_, target the default branch and turn on _Restrict updates_. Add the _Repository admin_ role to the bypass list, set to pull requests only. Then the operator can merge pull requests, and the integration that agents and the controller share can't push to or merge into the default branch. Don't add that integration to the bypass list. Switchyard never merges into the default branch, and this ruleset is what enforces it ([ADR-0009](adr/0009-controller-writes-and-repository-rules.md)).
- **The configured merge method allowed.** The repository's pull request settings must allow `mergeMethod` (squash by default), which the controller uses to merge increment PRs into plan branches.
- **A `switchyard` label.** The operator puts it on a PR to have Switchyard work on it. Unlabeled PRs other than a plan's own get no turns.
- **Plans in the [planning guide](planning.md) format**, in a file on the default branch, such as `docs/plans/NNN-name.md`. The controller reads each increment's `### N. Title` section from it.
- **PRs from branches in the same repository.** Switchyard ignores PRs from forks, so agents and the operator push branches to the repository itself.
- **GitHub access for the agent VM and the controller.** Both reach GitHub through integrations that add credentials outside the VMs. Give both read-write access to the repository: agents push branches, open PRs and publish reviews and replies; the controller creates plan branches, merges increment PRs, opens plan PRs and comments on PRs.
- **Agent instructions that say how to set up its tools**, in a file such as `AGENTS.md` or `CLAUDE.md`. Agents set up the repository's toolchain as these say before running its checks. The agent VM installs no repository's tools. Name the checks to run, too. A check that can't run on the agent VM, such as one that needs a database service, is left to CI.

## Optional

- **CI.** Agents fix failed checks. Pending or absent checks don't hold a PR back.
- **A ruleset requiring checks on plan branches.** Without it, an increment PR can merge before its CI finishes. With it, GitHub refuses the merge until checks pass, and the controller tries again on a later sweep.
- **Repository docs that agents read**, such as a review guide or ADRs. Turn prompts carry the blocking rule and the agent boundaries themselves.
