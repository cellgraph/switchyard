# Plan 010 — Operating guide and releases

When this plan is done, an agent can learn to operate Switchyard from the installed CLI, and an operator can deploy a Switchyard release from automation and check it afterwards. Covers [#107](https://github.com/cellgraph/switchyard/issues/107) and [#105](https://github.com/cellgraph/switchyard/issues/105).

## Increments

### 1. Operating guide

**Goal:** An agent with only the installed CLI can learn every command and how to operate Switchyard.

**Done when:**

- `switchyard guide` prints an operating guide in Markdown. The guide is one file in this repository and ships with each deploy.
- The guide covers each command and its arguments, which commands only read and which change state on GitHub, how to read `status`, and what to do when a plan or workflow pauses.
- `switchyard help` and the usage text point to the guide.
- `guide` and `help` work without configuration, a database or credentials.

**Out of scope:** A second copy of the guide, a skill or an MCP server.

### 2. Releases

**Goal:** Switchyard publishes versioned releases that deploy the same way every time and can be checked once deployed.

**Done when:**

- A release is a version tag on the default branch. A doc says how to cut one.
- The Rex version is pinned in this repository, alongside the provider CLIs. Deploy and provisioning install the pinned version.
- `status` shows the deployed release and commit, and the agent VM's Rex and provider CLI versions.
- A check run against a deployed controller fails if the controller isn't running the expected release, can't read an enabled repository, or can't reach the agent VM. It also fails if the agent VM's versions differ from the release's pins, and says to re-provision it.
- The deploy script and the check run without prompts on a fresh Linux machine that has SSH access and a checkout of the release.

**Out of scope:** CI workflows, credentials or values for any particular environment. Re-provisioning the agent VM as part of a deploy.

### 3. Native Claude session retention

**Goal:** Claude Code removes its own old sessions on the agent VM, and Switchyard's housekeeping no longer does.

**Done when:**

- Provisioning sets Claude Code's native retention period from a value in the agent environment file.
- Housekeeping no longer removes Claude Code session records. Turn directories and Codex sessions are removed as before.
- `status` reports what housekeeping still removes.

**Open questions:**

- Does Codex have a native retention setting? If it does, use it and drop the Codex cleanup too.
