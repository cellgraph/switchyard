# Operating the reconciliation worker

Use the [CLI operating guide](cli.md) to inspect the controller and notification delivery, including when the controller is stopped.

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

Press Ctrl-C or send SIGINT or SIGTERM to the worker PID. The controller closes its webhook listener and connections, stops periodic sweeps, and cancels discovery. An active PR operation can finish evidence refresh, coordination and retry bookkeeping. An active plan operation can finish its current increment’s coordination. Shutdown closes admission to new reservations and Rex authorizations immediately. A Rex handoff authorized before closure can record its acknowledgement within the drain.

After 90 seconds the controller cancels outstanding I/O. If it fails to settle, the controller exits one second later. Use a two-minute service stop timeout to allow cleanup. The database retains completed commits. Worker status reports an interrupted owner when a process exits before recording its stop. A replacement can claim the database once the old process exits.

Restart runs a full sweep and rediscovers work missed while the process was stopped. SQLite preserves GitHub retry deadlines and operator holds. Local claims with lost owners become unknown. Existing PR and plan coordination inspect unresolved Rex attempts using their original correlation. Use `agent recover` for separately dispatched executions. The [agent CLI](agent-sessions.md) also supports individual inspection and targeted Rex interruption. Enable role dispatch and follow the separate [cutover procedure](autonomous-pr-workflow.md#cutover-and-rollback) when deploying autonomous coordination.

## Start with dispatch admission closed

Use `--closed-admission` with the usual controller and named-agent configuration. The switch closes dispatch admission for the lifetime of that controller process, including when combined with `--once`. Discovery, webhook intake, PR lifecycle and trusted check observations, merge reconciliation, and recovery of recorded attempts still run. The coordinators cannot reserve new assignments, create retry executions, claim previously reserved assignments for launch, or authorize a Rex launch. They can observe previously authorized attempts through their stored placement and correlation, preserving unknown outcomes when the evidence remains uncertain.

1. Under the operations lock, exclude independent `agent run` and other dispatching processes. Record the current holds, assignments, execution IDs and Rex authorization evidence. Stop and drain the existing controller. Keep both the current and previous placements available for recorded-attempt recovery.
2. Start the validated release with the reviewed config pair. For example, use `npm start -- --closed-admission /absolute/path/to/config.json`. Confirm the startup log contains `{"event":"controller_admission","open":false}` before accepting reconciliation evidence. Verify the effective role bindings and trusted check producers from the staged files.
3. Verify a successful full sweep, discovery and reconciliation of newly eligible work, trusted check observations on the exact head, and recovery through the original placement. Compare assignments, execution IDs and authorization records against the inventory, along with Rex launch evidence. Exercise this sequence in a disposable fixture with a PR that becomes eligible after inventory, including a rehearsal with the previous configuration.
4. For rollback, keep the holds, stop and drain under the same lock, and inspect recorded attempts and GitHub effects. Restore the prior reviewed config pair while retaining the live database and both placements' evidence. Start a compatible, validated release with `--closed-admission` and repeat verification. If that start is unavailable, keep the controller stopped and use read-only status and authorized recovery commands.
5. Reopen admission only after explicit operator authorization. Account for eligible work discovered during the closed window and verify the effective holds before stopping and restarting without `--closed-admission`.
