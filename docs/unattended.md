# Operating the reconciliation worker

The worker discovers pull requests in enabled repositories and observes eligible PRs and their exact-head CI. Run it with or without an authenticated webhook receiver using the same command. The GitHub App guide describes the installation, [repository configuration](github-app.md#configure-enabled-repositories) and [retry behavior](github-app.md#rate-limits-and-retries).

## Run and inspect

Use a [fresh SQLite path](state-model.md#sqlite-baseline). Set the App client ID and private key path in the environment. Supply `GITHUB_WEBHOOK_SECRET` to enable the receiver. The worker runs a startup sweep and continues at the configured positive interval with or without a webhook secret.

```sh
export SWITCHYARD_DB_PATH=/absolute/path/to/switchyard-dev.sqlite
export GITHUB_APP_CLIENT_ID=YOUR_APP_CLIENT_ID
export GITHUB_APP_PRIVATE_KEY_PATH=/absolute/path/to/github-app.pem
npm start -- /absolute/path/to/config.json
```

Use the same database path in a second terminal to inspect the worker and its tracked PRs. The JSON output includes the enabled repositories, process state, last pass timestamps and success, current PR heads and GitHub status, and operator holds. Worker logs report pass outcomes and repository or PR errors. Review references have their own inspection command.

```sh
npm start -- --worker-status
npm start -- --review-status owner/repo#7
```

Stop the continuous worker before running a one-off sweep against the same database. The command exits with a failure status if a discovery or observation fails or is deferred. Other successful updates from the same pass are retained.

```sh
npm start -- --once /absolute/path/to/config.json
```

## Stop and restart

Press Ctrl-C or send SIGINT or SIGTERM to the worker PID. The worker closes the webhook listener and its connections, stops periodic scheduling, and skips queued targets and discovery. It drains the current PR reconciliation through evidence coordination, including merged PR execution recovery, or the current plan operation. Validated evidence can still be recorded. New reservations, Rex launch authorizations and continuation into the next plan increment require admission to remain open.

The drain deadline cancels outstanding controller I/O after 60 seconds. If a dependency fails to settle, the process exits after a further five seconds. The deployment's effective stop timeout must allow at least that much time plus margin. A clean exit records the worker stop and closes SQLite. After a forced exit, a replacement claims the database and reconciles from the last committed state, including GitHub changes missed during shutdown.

An authorized Rex launch can still record its acknowledgement during the drain. Native assignments run independently of the controller. Restart recovers the original attempt from its correlated Rex evidence, including when the launch acknowledgement was lost. Uncertainty does not authorize another launch. Standalone `agent run` still requests cancellation on its selected placement when signaled.

Restart runs a full sweep and rediscovers work missed while the process was stopped. SQLite preserves GitHub retry deadlines and operator holds. Local claims with lost owners become unknown. Run `agent recover` separately after a controller restart to reconcile unresolved Rex attempts. The [agent CLI](agent-sessions.md) also supports individual inspection and targeted Rex interruption. Enable role dispatch and follow the separate [cutover procedure](autonomous-pr-workflow.md#cutover-and-rollback) when deploying autonomous coordination.
