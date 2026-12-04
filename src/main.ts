#!/usr/bin/env node
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig } from "./config.ts";
import { GitHub } from "./github.ts";
import { planBranch, planIncrement } from "./plan.ts";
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
  plan start OWNER/REPO PATH
                         Create plan/NAME from the default branch for the plan file at PATH
                         there, such as docs/plans/NAME.md, and run its increments
  plan resume OWNER/REPO PATH
                         Continue a paused plan, with fresh retry counts
  plan stop OWNER/REPO PATH
                         Stop running a plan. Its branch and PRs stay on GitHub.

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
  case "plan": {
    const [action, name, path] = args;
    const config = loadConfig(configPath);
    const repository = config.repositories.find(
      (entry) => entry.toLowerCase() === name?.toLowerCase(),
    );
    const branch = path === undefined ? null : planBranch(path);
    if (!["start", "resume", "stop"].includes(action ?? "") || branch === null) {
      console.error(usage);
      process.exitCode = 2;
      break;
    }
    if (repository === undefined) {
      console.error(`${name} isn't an enabled repository`);
      process.exitCode = 1;
      break;
    }
    const store = new Store(config.databasePath);
    if (action === "resume" || action === "stop") {
      const done =
        action === "resume"
          ? store.resumePlan(repository, path!)
          : store.endPlan(repository, branch);
      if (done) {
        console.log(
          action === "resume"
            ? `Resumed ${path}. The next sweep continues it.`
            : `Stopped ${path}. ${branch} and its PRs stay on GitHub. An open increment PR ` +
                `continues as an ordinary PR: it's reviewed and revised, but never merged. Close it ` +
                `to stop that.`,
        );
      } else {
        console.error(
          `${path} isn't ${action === "resume" ? "a paused" : "a running"} plan in ${repository}`,
        );
        process.exitCode = 1;
      }
      break;
    }
    const recorded = store.plans(repository).find((plan) => plan.branch === branch);
    if (recorded !== undefined && recorded.state !== "starting") {
      console.error(`${path} is already running in ${repository}`);
      process.exitCode = 1;
      break;
    }
    const github = new GitHub(config.githubApiUrl);
    try {
      // A start that failed or lost GitHub's answer is completed from its recorded commit.
      let plan = recorded;
      if (plan === undefined) {
        const { defaultBranch, url } = await github.repository(repository);
        const baseSha = await github.branchHead(repository, defaultBranch);
        // Increment 1 reads the plan again when it starts. Reading it now catches a wrong path.
        const text = await github.file(repository, path!, baseSha);
        if (planIncrement(text, 1) === null) {
          throw new Error(`${path} on ${defaultBranch} has no "### 1. Title" increment`);
        }
        store.startPlan({
          repository,
          branch,
          path: path!,
          url: `${url}/blob/${defaultBranch}/${path}`,
          defaultBranch,
          baseSha,
        });
        plan = store.plans(repository).find((entry) => entry.branch === branch)!;
      }
      if (!(await github.branchesAt(repository, plan.baseSha)).includes(branch)) {
        try {
          await github.createBranch(repository, branch, plan.baseSha);
        } catch (error) {
          throw new Error(
            `${error instanceof Error ? error.message : error}. Run plan start again to retry, ` +
              `or plan stop to forget the plan`,
          );
        }
      }
      store.planCreated(plan);
      console.log(
        `Created ${branch} from ${plan.defaultBranch}. The next sweep starts increment 1.`,
      );
    } catch (error) {
      console.error(`Couldn't start ${path}: ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    } finally {
      if (github.rateLimit !== null) store.recordRateLimit(github.rateLimit);
    }
    break;
  }
  default:
    console.error(usage);
    process.exitCode = command === undefined || command === "help" ? 0 : 2;
}
