# Plan 012 — Engineers, environments and notification channels

When this plan is done, the operator can define engineers and the VMs they run on, choose the engineers for one plan or issue run from the command line, and choose where notifications go: exe.dev, Telegram or Slack. Covers [#128](https://github.com/cellgraph/switchyard/issues/128) and [#130](https://github.com/cellgraph/switchyard/issues/130).

## Increments

### 1. Review evidence without exact-head matching

**Goal:** Engineer instructions no longer require review and CI evidence to match the exact PR head SHA. A Reviewer turn no longer fails because its review is on a different commit from the one it reported.

**Done when:**

- `AGENTS.md` no longer tells engineers to check that review and CI evidence matches the exact PR head SHA. Its other working agreements are unchanged.
- When a Reviewer turn reports a review that GitHub shows by `engineerLogin`, the review counts for the commit GitHub shows it on.
- A Reviewer turn whose review GitHub doesn't show, or shows under another author, still fails as it does today.
- `docs/architecture.md` describes the review check as it now works.

**Out of scope:** Editing ADRs, the readiness rule, recording reviews per head, the `sha` parameter on increment merges, and the Reviewer prompt's instruction to publish with `commit_id` set to the head.

### 2. Named engineers

**Goal:** The configuration defines named engineers, and each role defaults to one. Trying another model means adding an engineer and pointing a role at it.

**Done when:**

- `engineers` in the configuration maps names to a provider, model and optional effort, as roles take them today. `reviewer` and `implementer` each name an engineer. The release notes say how to convert a configuration.
- Loading a configuration whose role names an unknown engineer fails and names the role and the engineer.
- Each turn records the name of the engineer that ran it, and `status` shows it with the turn.
- The architecture overview, setup guide and operating guide describe engineers.

**Out of scope:** Role assignments per repository ([#88](https://github.com/cellgraph/switchyard/issues/88)).

### 3. Choose engineers for a run

**Goal:** The operator picks the Reviewer and Implementer for one plan or issue run without changing the configuration.

**Done when:**

- `plan start` and `issue start` take `--reviewer NAME` and `--implementer NAME`. An unknown name is refused, and the message lists the configured engineers.
- A plan's choice applies to its increment PRs and its plan PR. An issue run's choice applies to its PR. A role without a flag uses the configured default when its turn starts.
- Running `plan start` or `issue start` again with a flag changes that role's engineer for later turns. Running it again without the flag keeps the earlier choice.
- `status` shows a run's chosen engineers where they differ from the defaults.
- The operating guide describes the flags.

**Out of scope:** Choosing engineers for a labeled PR that no plan or issue run opened.

### 4. Named execution environments

**Goal:** The configuration names the engineer VMs that turns run on, each with its own turn limit. Each engineer runs in one of them.

**Done when:**

- `environments` in the configuration maps names to a Rex server, replacing `engineerRexServer`. Each engineer names its environment. The release notes say how to convert a configuration.
- `maxConcurrentTurns`, `retentionDays` and `minFreeDiskGiB` apply to each environment. Set at the top level, they're the default for every environment, and an environment can set its own.
- A turn starts only when its engineer's environment has a free slot. A full environment doesn't hold back turns for another.
- Each turn records its environment, and settling, collecting, killing and cleaning up a turn use it. A running turn whose environment is no longer configured counts as unknown.
- Housekeeping, free disk, the low-disk notification, the versions in `status` and `check` cover each environment and name it.
- The smoke test passes with one environment configured.

**Out of scope:** Several interchangeable hosts in one environment. Moving a turn between environments. Overriding other settings per environment.

### 5. Notification channels

**Goal:** The configuration chooses where direct notifications go: exe.dev, Telegram or Slack. Each channel is one implementation behind a shared interface, so adding a channel leaves the sweep unchanged. [ADR-0010](../adr/0010-notification-channels.md)

**Done when:**

- `notifications` names one channel and its settings, or turns direct notifications off. It replaces `notifyUrl`. The release notes say how to convert a configuration.
- `exe` posts to its URL as today. `telegram` sends to the configured chat through the Telegram Bot API at its URL. `slack` posts a Slack incoming-webhook message to its URL. Each URL points at an integration that holds the channel's secret and adds it, so the configuration holds no secret.
- Each channel's message shows the headline, the time, the repository and PR or plan, and a link to it.
- A failed delivery is retried on the next sweep, as today.
- A command sends a test notification through the configured channel and fails with the channel's error when delivery fails.
- The setup guide says how to set up the exe.dev integration for each channel and which URL to configure.

**Out of scope:** Several channels at once. Reading secrets from the environment or a file. Replies or buttons in Slack or Telegram.
