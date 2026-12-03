# Switchyard architecture

[ADR-0008](adr/0008-run-plans-unattended.md) records the current decisions. [Plan 007](plans/007-unattended-plan-execution.md) rebuilds the controller in increments. Other operating docs describe the previous controller until the plan's cutover.

## Controller

One Node.js process on the controller VM, run by systemd as `switchyard serve`. It needs no build step: Node.js runs the TypeScript sources directly.

Every `sweepIntervalSeconds`, it lists open PRs in each enabled repository with one GitHub REST request. The request carries the ETag of the last listing, so an unchanged repository costs a `304` response. `reconcile` compares the listing with the PRs recorded in SQLite and tracks new or changed same-repository PRs. A tracked PR missing from the listing is no longer open. A failing repository is recorded and retried on the next sweep.

| Command                    | Effect                                                     |
| -------------------------- | ---------------------------------------------------------- |
| `switchyard serve`         | Sweep repeatedly. SIGTERM ends it; the next start resumes. |
| `switchyard reconcile`     | Sweep once and print status. Exits 1 if a repository fails |
| `switchyard status`        | Last sweep, GitHub rate limit and open PRs per repository  |
| `switchyard status --json` | The same, for scripts                                      |

The configuration file, at `SWITCHYARD_CONFIG` (default `/etc/switchyard/config.json`), sets the GitHub API base URL, the notification endpoint, the enabled repositories, the sweep interval and the database path. The controller has read-only GitHub access through that URL and holds no GitHub credential.

## Scripts

These scripts work on any Linux VM with systemd that's reachable over SSH with passwordless sudo. Values for a particular environment, and the script that creates its VMs, live in `switchyard-infra`.

- `scripts/deploy HOST COMMIT CONFIG_JSON` installs the pinned Node.js and pnpm, copies the commit with `git archive`, installs its dependencies from a store shared by all releases, and restarts the service. It fails unless a sweep succeeds afterwards.
- `scripts/provision-agent HOST ENV_FILE` installs Node.js, pnpm, pinned Claude Code and Codex CLIs, and Rex. It points `git` and `gh` at the configured GitHub host and installs the environment's global agent instructions as `~/.codex/AGENTS.md` and `~/.claude/CLAUDE.md`. Provider logins are a one-time interactive step.
- `scripts/smoke CONTROLLER_HOST AGENT_HOST FIXTURE_REPO` runs an agent through Rex to clone, push, open a PR, review it and read checks, then checks that the agent can't update the default branch and that the controller reports the PR open and then closed.
