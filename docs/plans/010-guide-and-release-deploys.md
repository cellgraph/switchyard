# Plan 010 — Operating guide and release deploys

When this plan is done, an agent can learn to operate Switchyard from the installed CLI, and a tagged release can be deployed to the controller without a workstation and checked afterwards. Covers [#107](https://github.com/cellgraph/switchyard/issues/107), [#105](https://github.com/cellgraph/switchyard/issues/105) and this repository's part of [switchyard-infra#17](https://github.com/cellgraph/switchyard-infra/issues/17).

The deploy workflow itself, triggered by a release tag in `switchyard-infra` that pins a Switchyard tag, is the operator's work in `switchyard-infra` after this plan.

## Increments

### 1. Operating guide

**Goal:** An agent with only the installed CLI can learn every command and how to operate Switchyard.

**Done when:**

- `switchyard guide` prints an operating guide in Markdown. The guide is one file in this repository and ships with each deploy.
- The guide covers each command and its arguments, which commands only read and which change state on GitHub, how to read `status`, and what to do when a plan or workflow pauses.
- `switchyard help` and the usage text point to the guide.
- `guide` and `help` work without configuration, a database or credentials.

**Out of scope:** A second copy of the guide, a skill or an MCP server.

### 2. Pinned, checkable releases

**Goal:** A deploy installs the same versions every time, and a check run afterwards says whether the release is working.

**Done when:**

- The Rex version is pinned in this repository, alongside the provider CLIs. Deploy and provisioning install the pinned version.
- `status` shows the deployed release and commit, and the agent VM's Rex and provider CLI versions.
- A check run against a deployed controller fails if the controller isn't running the expected release, can't read an enabled repository, or can't reach the agent VM. It also fails if the agent VM's versions differ from the release's pins, and says to re-provision it.
- The deploy script and the check run without prompts on a fresh Linux machine that has the SSH key and a checkout at the release.

**Out of scope:** The GitHub Actions workflow and its credentials. Re-provisioning the agent VM as part of a deploy.

### 3. Native Claude session retention

**Goal:** Claude Code removes its own old sessions on the agent VM, and Switchyard's housekeeping no longer does.

**Done when:**

- Provisioning sets Claude Code's native retention period from a value in the agent environment file.
- Housekeeping no longer removes Claude Code session records. Turn directories and Codex sessions are removed as before.
- `status` reports what housekeeping still removes.

**Open questions:**

- Does Codex have a native retention setting? If it does, use it and drop the Codex cleanup too.
