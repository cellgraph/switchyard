# Switchyard CLI operating guide

From a checkout, use `npm start -- COMMAND`. This guide abbreviates that invocation as `switchyard COMMAND`. For scripts, run `node src/main.ts COMMAND` from the checkout or deployed release to receive application output directly.

Run `switchyard --help`, `switchyard plan --help`, `switchyard workflow --help` or `switchyard agent --help` for arguments and operation types. Read this guide from the CLI with `switchyard --guide`. Help and the guide work with no config, credentials or database.

## Select the database

Set `SWITCHYARD_DB_PATH` to an absolute path. For local work, choose a fixture or your development database. For a deployment, get the effective path from the operator or the controller unit and its overrides. Inspect using an account with read access to the database and any SQLite WAL sidecars. To share a fixture offline, checkpoint it with the writer stopped or take a SQLite backup. The default `switchyard.sqlite` is relative to the current directory.

Local inspection works with both services stopped. It opens a supported database read-only and needs no GitHub or Telegram credentials, config or Rex connection. A missing path or unsupported schema is an error. Upgrade through the normal deployment procedure before inspecting older schemas with this release.

## Trace an alert or ID

1. Start with `switchyard status` or `switchyard status --json`. Follow an alert's `Inspect` command to the current record. The event number and observation time identify the historical notification. Its Telegram receipt leaves workflow attention outstanding until the workflow or operator resolves it.
2. Use `switchyard plan list` to identify the plan and `switchyard plan attention` to see plans awaiting a decision. Run `switchyard plan inspect PLAN_ID` and follow the current increment's `publication.pullRequest` or the summary's `pullRequest` to the PR. The `revision` identifies the approved plan commit.
3. Use `switchyard workflow list` or `switchyard workflow attention` to identify the workflow, then `switchyard workflow inspect 'OWNER/REPO#NUMBER'` to get its head, assignments, executions and review history. Compare `headSha` with the notification and with the CI head in status. A changed head or stale observation requires fresh evidence before acceptance.
4. Follow an `execution:ID` reference or an assignment's execution record with `switchyard agent status EXECUTION_ID`. It shows the persisted execution and session, including available Rex identifiers. A status of `unknown` requires evidence about the original attempt and possible publication. Get operator authorization before replaying, abandoning, replacing evidence or attesting quiescence. `agent inspect` can contact Rex and reconcile the outcome in SQLite. It is state-changing.

Read the attention `reason` for the observed condition, the `action` for the required follow-up, and the `references` for evidence locators. An eligible workflow marked `ready` awaits human acceptance of the exact head in GitHub. A `stopped` workflow or plan is an operator hold. Resume requires authorization. Exhausted execution allowances require authorization for a grant or retry. Inspect current evidence and authorization before acting on any attention request.

## Output and access

`status` defaults to text. `status --json` produces one JSON object with the same observations. Key fields include `observedAt`, `plans[].increment`, `plans[].revision`, `workflows[].headSha`, `workflows[].ci`, `workflows[].attention`, `outbox` and `reconciliation`. CI lists configured names with exact-head outcomes such as `passed`, `failed`, `pending` or `missing`. Read alongside `ci.observedAt` and `ci.freshness` (`current`, `stale` or `missing`). A recorded pass with stale or missing observation timing is historical evidence. A null required-check list means configuration has not been observed. An empty list means no checks are configured.

`plan list`, `plan attention`, `plan inspect`, `workflow list`, `workflow attention`, `workflow inspect`, `agent status`, `--worker-status` and `--review-status` emit JSON by default. Plan list and attention are arrays. Workflow list contains `workflows` and `queuedInitiations`. Workflow attention is an array. Inspect emits a single object with history or transitions and assignments. Agent status emits `execution` and `session`. The worker status flag reports the persisted worker and its local PID check. Use status for elapsed-time freshness.

Successful commands use stdout and exit 0. Diagnostics go to stderr. Invalid arguments, unreadable state and failed operations exit nonzero. `agent run` prints the execution ID to stderr before dispatch and emits the recorded result on stdout. Outcomes other than completed exit nonzero. `agent cancel` emits the result and exits nonzero unless interruption was requested. `--resume-github` emits a text acknowledgment.

State-changing operations require a writable database and appropriate operator authority:

| Command                                                                    | Effect and additional access                                                                                                                            |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plan approve`                                                             | Reads the exact revision with the controller config and GitHub App credentials. Authorizes dispatch through the controller.                             |
| `plan direction`, `plan stop`, `plan resume`                               | Record direction, association or retry, stop future dispatch, or resume. A retry can authorize additional execution.                                    |
| `workflow initiate`                                                        | Uses the controller config and queues coordination that can dispatch.                                                                                   |
| `workflow direction`, `workflow grant`, `workflow stop`, `workflow resume` | Record direction or recovery, grant capacity, stop future dispatch, or resume.                                                                          |
| `agent run`                                                                | Dispatches using the selected native runtime, working directory and credentials.                                                                        |
| `agent inspect`, `agent recover`, `agent cancel`                           | Can contact Rex using the configured SSH access, reconcile attempts or request interruption.                                                            |
| `delivery requeue EVENT_ID`                                                | Makes a failed notification eligible after repair. Delivered receipts and pending events are protected. No Telegram credentials are needed for requeue. |
| `--resume-github`                                                          | Clears the retry pause and retains recorded deadlines.                                                                                                  |
| `[--once] CONFIG.json`                                                     | Runs the controller and can dispatch. Requires configured GitHub App and native execution access.                                                       |

Detailed procedures are in the [approved plan guide](approved-plan-workflow.md), [PR workflow guide](autonomous-pr-workflow.md), [worker guide](unattended.md) and [native execution guide](agent-sessions.md).

## Telegram delivery and health

The [sender unit](systemd/switchyard-sender.service) is an independent consumer. Coordinate installation and recovery in [switchyard-infra](https://github.com/cellgraph/switchyard-infra/blob/main/phase-d.md). Use the same release and SQLite path as the controller. Stage the unit with the operator, verifying account, release and path against the live controller configuration. The sender uses `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. The operator maps the provisioned names in `/etc/switchyard/telegram.env` and retains root ownership and mode `0600`. Systemd loads the file for the unprivileged sender. Use synthetic inputs in development. Start the sender through its service so the lock enforces one consumer.

At the approved deployment checkpoint, stop the sender and controller before the database snapshot or release change. Schema 26 upgrades the existing outbox in place and retains pending events and receipts. Restore the matching release and pre-upgrade snapshot if rolling back to a binary that requires schema 25. After authorized activation, verify sender freshness and confirm live Telegram delivery and its SQLite receipt before releasing increment 3. For planned maintenance, stop `switchyard-sender.service` before stopping `switchyard.service`. Start the controller first and resume the sender when the controller has completed a full sweep. Existing committed alerts remain eligible during and after recovery.

The sender polls every five seconds while idle. Attempts use a five-second exponential backoff capped at 15 minutes, with Telegram's longer `retry_after` applied to the destination when provided. [Telegram Bot API](https://core.telegram.org/bots/api#sendmessage) After permanent failure, inspect the category using status, repair the cause and run `switchyard delivery requeue EVENT_ID`. The event retains its original observation and reference even if the workflow has moved on. Delivery is at least once. If Telegram accepts a request before the sender can persist the receipt, a repeat may arrive with the same event number. Use that number to recognize the repeat.

The sender detects stale controller progress after three sweep intervals or two minutes, whichever is longer. Startup has this grace to finish a pass. Shutdown has the same grace from the recorded shutdown time. A controller that continues completing passes but cannot finish a successful full sweep for that window triggers a separate alert. Short failures and deferrals fall within the window. Hint-only passes and restarts preserve the full-sweep condition, and repeated deferrals age into an alert. A successful full sweep clears the continuing condition, allowing a later episode to alert. Sender freshness becomes stale after 30 seconds without progress.
