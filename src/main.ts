#!/usr/bin/env node
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig } from "./config.ts";
import { GitHub } from "./github.ts";
import { Rex } from "./rex.ts";
import { status, statusText } from "./status.ts";
import { Store } from "./store.ts";
import { Controller, log } from "./sweep.ts";

const usage = `Usage: switchyard <command>

Commands:
  serve                  Reconcile enabled repositories every sweep interval
  reconcile              Read enabled repositories from GitHub once, without starting turns
  status [--json]        Show repositories, PR workflows and the GitHub rate limit
  resume OWNER/REPO#N    Continue a paused workflow, with fresh review, revision and retry counts

Reads its configuration from SWITCHYARD_CONFIG (default /etc/switchyard/config.json).`;

const [command, ...args] = process.argv.slice(2);
const configPath = process.env.SWITCHYARD_CONFIG ?? "/etc/switchyard/config.json";

function controller() {
  const config = loadConfig(configPath);
  const store = new Store(config.databasePath);
  return {
    config,
    store,
    controller: new Controller(
      config,
      store,
      new GitHub(config.githubApiUrl),
      new Rex(config.agentRexServer),
    ),
  };
}

switch (command) {
  case "serve": {
    const { config, controller: sweeper } = controller();
    log({ event: "started", repositories: config.repositories });
    // SIGTERM ends the process with its default action. Each step commits as it goes, and the
    // next start reconciles from GitHub and the recorded turns. (ADR-0008)
    for (;;) {
      await sweeper.sweep();
      await sleep(config.sweepIntervalSeconds * 1000);
    }
  }
  case "reconcile": {
    const { config, store, controller: sweeper } = controller();
    await sweeper.readRepositories();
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
  case "resume": {
    const match = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(args[0] ?? "");
    if (match === null) {
      console.error(usage);
      process.exitCode = 2;
      break;
    }
    const config = loadConfig(configPath);
    if (new Store(config.databasePath).resume(match[1]!, Number(match[2]))) {
      console.log(`Resumed ${match[1]}#${match[2]}. The next sweep continues it.`);
    } else {
      console.error(`${match[1]}#${match[2]} isn't an open PR in an enabled repository`);
      process.exitCode = 1;
    }
    break;
  }
  default:
    console.error(usage);
    process.exitCode = command === undefined || command === "help" ? 0 : 2;
}
