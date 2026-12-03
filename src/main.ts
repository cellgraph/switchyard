#!/usr/bin/env node
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig } from "./config.ts";
import { status, statusText } from "./status.ts";
import { Store } from "./store.ts";
import { log, sweep } from "./sweep.ts";

const usage = `Usage: switchyard <command>

Commands:
  serve            Reconcile enabled repositories every sweep interval
  reconcile        Reconcile enabled repositories once
  status [--json]  Show repositories and open PRs

Reads its configuration from SWITCHYARD_CONFIG (default /etc/switchyard/config.json).`;

const [command, ...args] = process.argv.slice(2);
const configPath = process.env.SWITCHYARD_CONFIG ?? "/etc/switchyard/config.json";

switch (command) {
  case "serve": {
    const config = loadConfig(configPath);
    const store = new Store(config.databasePath);
    log({ event: "started", repositories: config.repositories });
    // SIGTERM ends the process with its default action. Each sweep commits per repository,
    // and the next start reconciles from GitHub. (ADR-0008)
    for (;;) {
      await sweep(config, store);
      await sleep(config.sweepIntervalSeconds * 1000);
    }
  }
  case "reconcile": {
    const config = loadConfig(configPath);
    const store = new Store(config.databasePath);
    await sweep(config, store);
    const report = status(config, store);
    console.log(statusText(report));
    if (report.repositories.some((repo) => repo.error !== null)) process.exitCode = 1;
    break;
  }
  case "status": {
    const config = loadConfig(configPath);
    const report = status(config, new Store(config.databasePath));
    console.log(args.includes("--json") ? JSON.stringify(report, null, 2) : statusText(report));
    break;
  }
  default:
    console.error(usage);
    process.exitCode = command === undefined || command === "help" ? 0 : 2;
}
