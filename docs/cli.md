# Switchyard CLI operating guide

From a checkout, use `pnpm start COMMAND`. pnpm passes a literal `--` through to the CLI, so omit it. This guide abbreviates that invocation as `switchyard COMMAND`. For scripts, run `node src/main.ts COMMAND` from the checkout or deployed release to receive application output directly.

Run `switchyard --help`, `switchyard plan --help`, `switchyard workflow --help` or `switchyard agent --help` for arguments and operation types. Read this guide from the CLI with `switchyard --guide`. Help and the guide work with no config, credentials or database.

## Select the database

Set `SWITCHYARD_DB_PATH` to an absolute path. For local work, choose a fixture or your development database. For a deployment, get the effective path from the operator or the controller unit and its overrides. Inspect using an account with read access to the database and any SQLite WAL sidecars. To share a fixture offline, checkpoint it with the writer stopped or take a SQLite backup. The default `switchyard.sqlite` is relative to the current directory.

Local inspection works with the controller stopped. It opens a supported database read-only and needs no GitHub or Telegram credentials, config or Rex connection. A missing path or unsupported schema is an error. Upgrade through the normal deployment procedure before inspecting older schemas with this release.

## Trace an alert or ID

1. Start with `switchyard status` or `switchyard status --json`. Follow an alert's `Inspect` command to the current record. The event number and observation time identify the historical notification. Its Telegram receipt leaves workflow attention outstanding until the workflow or operator resolves it.
2. Use `switchyard plan list` to identify the plan and `switchyard plan attention` to see plans awaiting a decision. Run `switchyard plan inspect PLAN_ID` and follow the current increment's `publication.pullRequest` or the summary's `pullRequest` to the PR. The `revision` identifies the approved plan commit.
3. Use `switchyard workflow list` or `switchyard workflow attention` to identify the workflow, then `switchyard workflow inspect 'OWNER/REPO#NUMBER'` to get its head, assignments, executions and review history. Compare `headSha` with the notification and with the CI head in status. Compare the observation timestamps with current evidence before acceptance.
4. Follow an `execution:ID` reference or an assignment's execution record with `switchyard agent status EXECUTION_ID`. It shows the persisted execution and session, including available Rex identifiers. A status of `unknown` requires evidence about the original attempt and possible publication. Get operator authorization before replaying, abandoning, replacing evidence or attesting quiescence. `agent inspect` can contact Rex and reconcile the outcome in SQLite. It is state-changing.

Read the attention `reason` for the observed condition, the `action` for the required follow-up, and the `references` for evidence locators. An eligible workflow marked `ready` awaits human acceptance of the exact head in GitHub. A stopped plan or an explicit workflow hold requires operator direction. Resume requires authorization. Exhausted execution allowances require authorization for a grant or retry. Inspect current evidence and authorization before acting on any attention request.

## Output and access

`status` defaults to text. `status --json` produces one JSON object with the same observations. Key fields include `observedAt`, `plans[].increment`, `plans[].revision`, `workflows[].headSha`, `workflows[].ci`, `workflows[].attention`, `outbox` and `reconciliation`. CI lists configured names with exact-head outcomes such as `passed`, `failed`, `pending` or `missing`. Use `ci.observedAt` and `githubObservedAt` to judge when evidence was collected. CI state `observed` includes successful observations with missing checks. State `unavailable` indicates that an attempt failed to establish CI evidence and cleared the checks used by the workflow gate. State `unrecorded` indicates that the snapshot lacks a timestamped CI observation for this head. A null `review` means the snapshot has no corroborated review for that head. Review evidence includes the GitHub review ID, outcome and submission time. `allowances` shows used or reserved slots and authorized totals. A null required-check list means configuration has not been observed. An empty list means no checks are configured.

Current assignments can show `not_started` when launch failure is confirmed. The execution includes the recorded `claimedAt` and `finishedAt` timestamps and the reason when available. A confirmed launch failure has a null `startedAt`. For other outcomes, `startedAt` reports the recorded claim time.

`plan list`, `plan attention`, `plan inspect`, `workflow list`, `workflow attention`, `workflow inspect`, `agent status`, `--worker-status` and `--review-status` emit JSON by default. Plan list and attention are arrays. Workflow list contains `workflows` and `queuedInitiations`. Workflow attention is an array. Inspect emits a single object with history or transitions and assignments. Agent status emits `execution` and `session`. The worker status flag reports the persisted worker and its local PID check.

Successful commands use stdout and exit 0. Diagnostics go to stderr. Invalid arguments, unreadable state and failed operations exit nonzero. `agent run` prints the execution ID to stderr before dispatch and emits the recorded result on stdout. Outcomes other than completed exit nonzero. `agent cancel` emits the result and exits nonzero unless interruption was requested. `--resume-github` emits a text acknowledgment.

State-changing operations require a writable database and appropriate operator authority:

| Command                                                                    | Effect and additional access                                                                                                |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `plan approve`                                                             | Reads the exact revision with the controller config and GitHub App credentials. Authorizes dispatch through the controller. |
| `plan direction`, `plan stop`, `plan resume`                               | Record direction, association or retry, stop future dispatch, or resume. A retry can authorize additional execution.        |
| `workflow initiate`                                                        | Uses the controller config and queues coordination that can dispatch.                                                       |
| `workflow direction`, `workflow grant`, `workflow stop`, `workflow resume` | Record direction or recovery, grant capacity, stop future dispatch, or resume.                                              |
| `agent run`                                                                | Dispatches using the selected native runtime, working directory and credentials.                                            |
| `agent inspect`, `agent recover`, `agent cancel`                           | Can contact Rex using the configured SSH access, reconcile attempts or request interruption.                                |
| `--resume-github`                                                          | Clears the retry pause and retains recorded deadlines.                                                                      |
| `[--once] CONFIG.json`                                                     | Runs the controller and can dispatch. Requires configured GitHub App and native execution access.                           |

Detailed procedures are in the [approved plan guide](approved-plan-workflow.md), [PR workflow guide](autonomous-pr-workflow.md), [worker guide](unattended.md) and [native execution guide](agent-sessions.md).

## Telegram delivery

The existing controller reads optional `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` settings. The operator maps the provisioned names in `/etc/switchyard/telegram.env`, keeps the file root-owned and mode `0600`, and uses the existing service environment mechanism for the unprivileged process. Use synthetic inputs in development. Set `SWITCHYARD_TELEGRAM_ENABLED=0` to disable delivery. Missing or invalid settings leave reconciliation available.

Schema 26 adds receipt and retry fields to the existing outbox and retains its events and receipts. Use the [approved deployment checkpoint](plans/005-operational-maturity.md#deployment-checkpoints) for snapshot, activation, verification and rollback. Restore the matching pre-upgrade snapshot if rolling back to a release that requires schema 25.

Delivery polls every five seconds while idle and sends one message at a time. `SWITCHYARD_TELEGRAM_MAX_ATTEMPTS` accepts a positive integer and defaults to 10 total attempts. Retries use exponential backoff starting at five seconds with a 30-minute local cap. Telegram's longer `retry_after` applies to the delayed event. Permanent or exhausted failures remain visible in delivery evidence. The event retains its original observation time, action and inspection reference after the workflow moves on.

At shutdown the controller stops taking new events and lets the active request and receipt finish within the [controller shutdown budget](plans/006-graceful-controller-shutdown.md). Pending events survive restart. If Telegram accepts a request before SQLite records the receipt, a repeat can arrive with the same event number.
