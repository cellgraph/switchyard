# Plan 009 — Work in another repository

When this plan is done, the operator can enable Cellgraph alongside Switchyard. Switchyard works only on the PRs it's meant to, agents can run Cellgraph's checks, and GitHub shows the operator what needs them. Covers [#82](https://github.com/cellgraph/switchyard/issues/82), [#86](https://github.com/cellgraph/switchyard/issues/86) and [#91](https://github.com/cellgraph/switchyard/issues/91).

## Increments

### 1. Opt-in PRs

**Goal:** Switchyard works only on its own plan PRs and on PRs the operator opts in.

**Done when:**

- Switchyard runs its review workflow on a plan's increment PRs, on the plan PR, and on other PRs labeled `switchyard`. It starts no turns on other PRs, such as Dependabot's or the operator's own.
- Adding the label starts a PR's workflow on the next sweep. Removing it starts no new turns.
- `status` lists only the PRs Switchyard works on.
- The smoke test labels its PR and checks that an unlabeled PR gets no turns.

### 2. Operator mentions

**Goal:** A PR that needs the operator shows up in their GitHub notifications, saying why.

**Done when:**

- The configuration names one operator login.
- Each notification about a PR is also posted as a comment on that PR. The comment mentions the operator and says what the PR needs from them.
- When an opt-in PR becomes ready to merge, it gets both a notification and a comment saying so.
- Each event produces one comment.
- `status` shows times in the configured time zone, with its abbreviation, as notifications do.

**Out of scope:** Assigning the operator or requesting their review.

### 3. Agent boundaries

**Goal:** Agents use what their tools do natively, stay out of infrastructure, and pass operational concerns to the operator instead of handling them in code.

**Done when:**

- Role instructions tell agents to prefer native tool and runtime capabilities to building their own. The Reviewer treats mechanism that duplicates a native capability as unneeded. The planning guide asks plan review to check the same.
- Role instructions say Switchyard agents have no access to the repository's infrastructure, such as cloud accounts, databases and deployments.
- Agents write concerns about deployment, configuration, tooling, migration or operations as notes for the operator, in the PR description or the review body. These notes don't block.
- The operator finds all of a plan's notes for the operator on its plan PR.

### 4. Repository-declared toolchain

**Goal:** Agents set up each repository's tools from what the repository declares. Switchyard doesn't choose a project's toolchain.

**Done when:**

- The agent VM has a pinned mise as its only bootstrap tool beyond Git, `gh`, Node and pnpm. Provisioning names no repository-specific tool.
- Role instructions tell agents to install a repository's declared tools (`mise install` when it has a `mise.toml`) before running its checks. When a check can't run in the agent's environment, such as one that needs a database service, agents leave it to CI and write a note for the operator.
- In a repository whose `mise.toml` declares uv, an agent's clone gets uv and the Python version the repository pins, with no operator steps.

**Out of scope:** A tool list in the environment. Services for tests, such as PostgreSQL.

### 5. Repository requirements

**Goal:** The operator can enable a new repository by following one short doc.

**Done when:**

- A doc lists what a repository needs: a ruleset that restricts updates to the default branch, with an admin bypass for pull requests; the configured merge method allowed; a `switchyard` label; plans in the [planning guide](../planning.md) format; PRs from branches in the same repository; GitHub access for the agent VM and controller; and any bootstrap tools beyond Git, `gh`, Node and pnpm declared in a `mise.toml`. It also lists what's optional.

**Out of scope:** Smoke-test checks for each requirement.
