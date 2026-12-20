#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type Config,
  type EngineerChoice,
  choiceText,
  engineerFlags,
  loadConfig,
} from "./config.ts";
import { optInLabel } from "./decide.ts";
import { GitHub } from "./github.ts";
import { issueProblems } from "./issue.ts";
import { planBranch, planIncrement } from "./plan.ts";
import { send, testNotification } from "./notify.ts";
import { checkProblems, readPins, readRelease } from "./release.ts";
import { Rex } from "./rex.ts";
import { type EngineerDisk, type Measured, status, statusText } from "./status.ts";
import { Store } from "./store.ts";
import { Dispatcher, log, serveLoop } from "./sweep.ts";

const usage = `Usage: switchyard <command>

Commands:
  guide                  Print the operating guide: each command, reading status, and what to do
                         when a plan or workflow pauses
  help                   Print this list
  serve                  Reconcile enabled repositories every sweep interval
  reconcile              Read enabled repositories from GitHub once, without starting turns
  status [--json]        Show the release, each environment, repositories, PR workflows and the
                         GitHub rate limit
  check RELEASE          Fail unless this dispatcher runs RELEASE, reads every enabled
                         repository, and reaches each environment with the release's pinned
                         versions
  notify                 Send a test notification through the configured channel, and fail
                         with the channel's error if it isn't delivered
  resume OWNER/REPO#N    Continue a paused workflow, with fresh review, revision and retry counts
  issue start OWNER/REPO#N [--reviewer NAME] [--implementer NAME]
                         Run an open issue whose description has a Goal and Done-when checks:
                         an Implementer opens a PR labeled switchyard that closes it. Run it
                         again to continue a paused run or to choose other engineers
  plan start OWNER/REPO PATH [--reviewer NAME] [--implementer NAME]
                         Create plan/NAME from the default branch for the plan file at PATH
                         there, such as docs/plans/NAME.md, and run its increments. Run it again
                         to choose other engineers for a running plan
  plan resume OWNER/REPO PATH
                         Continue a paused plan, with fresh retry counts
  plan stop OWNER/REPO PATH
                         Stop running a plan. Its branch and PRs stay on GitHub.

--reviewer and --implementer choose a configured engineer for the run's turns in that role,
instead of the role's default.

Reads its configuration from SWITCHYARD_CONFIG (default /etc/switchyard/config.json).
Run \`switchyard guide\` to learn how to operate Switchyard.`;

const [command, ...args] = process.argv.slice(2);
const configPath = process.env.SWITCHYARD_CONFIG ?? "/etc/switchyard/config.json";

const choiceGiven = (choice: EngineerChoice) =>
  choice.reviewer !== null || choice.implementer !== null;

/** Confirms a changed choice of engineers, such as `Later reviewer turns run as luna.` */
const chosenText = (choice: EngineerChoice) =>
  (["reviewer", "implementer"] as const)
    .filter((role) => choice[role] !== null)
    .map((role) => `Later ${role} turns run as ${choice[role]}.`)
    .join(" ");

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A Rex client for each configured environment, by name. */
const rexes = (config: Config) =>
  new Map(
    Object.entries(config.environments).map(([name, { rexServer }]) => [name, new Rex(rexServer)]),
  );

/** An environment's free disk and versions, or why each couldn't be read. */
async function measure(rex: Rex): Promise<Measured> {
  const [disk, versions] = await Promise.all([
    rex.freeDisk().then(
      (freeBytes): EngineerDisk => ({ freeBytes }),
      (error: unknown) => ({ error: message(error) }),
    ),
    rex.versions().catch((error: unknown) => ({ error: message(error) })),
  ]);
  return { disk, versions };
}

/** The status report, with what it measures in each environment. */
async function report(config: Config, store: Store) {
  const measured = Object.fromEntries(
    await Promise.all(
      [...rexes(config)].map(async ([name, rex]) => [name, await measure(rex)] as const),
    ),
  );
  return status(config, store, measured, { release: readRelease(), pins: readPins() });
}

function dispatcher() {
  const config = loadConfig(configPath);
  const store = new Store(config.databasePath);
  return {
    config,
    store,
    dispatcher: new Dispatcher(config, store, new GitHub(config.githubApiUrl), rexes(config)),
  };
}

switch (command) {
  // guide and help need no configuration, database or credentials.
  case "guide":
    process.stdout.write(readFileSync(new URL("../docs/guide.md", import.meta.url), "utf8"));
    break;
  case "help":
    console.log(usage);
    break;
  case "serve": {
    const { config, dispatcher: sweeper } = dispatcher();
    log({ event: "started", repositories: config.repositories });
    // SIGTERM ends the process with its default action. Each step commits as it goes, and the
    // next start reconciles from GitHub and the recorded turns. (ADR-0008)
    await serveLoop(
      () => sweeper.sweep(),
      () => sleep(config.sweepIntervalSeconds * 1000),
    );
  }
  case "reconcile": {
    const { config, store, dispatcher: sweeper } = dispatcher();
    await sweeper.readRepositories();
    const read = await report(config, store);
    console.log(statusText(read));
    if (read.repositories.some((repo) => repo.error !== null)) process.exitCode = 1;
    break;
  }
  case "status": {
    const config = loadConfig(configPath);
    const read = await report(config, new Store(config.databasePath));
    console.log(args.includes("--json") ? JSON.stringify(read, null, 2) : statusText(read));
    break;
  }
  case "check": {
    const expected = args[0];
    if (expected === undefined) {
      console.error(usage);
      process.exitCode = 2;
      break;
    }
    const { config, store, dispatcher: sweeper } = dispatcher();
    await sweeper.readRepositories();
    const read = await report(config, store);
    console.log(statusText(read));
    const problems = checkProblems(read, expected);
    for (const problem of problems) console.error(`Check failed: ${problem}`);
    if (problems.length > 0) process.exitCode = 1;
    else console.log(`Check passed: the dispatcher runs ${expected}.`);
    break;
  }
  case "notify": {
    const config = loadConfig(configPath);
    if (config.notifications === null) {
      console.error("Direct notifications are off: notifications is false.");
      process.exitCode = 1;
      break;
    }
    try {
      await send(config.notifications, testNotification(new Date().toISOString(), config.timeZone));
      console.log(`Sent a test notification through ${config.notifications.channel}.`);
    } catch (error) {
      console.error(`Couldn't send a test notification: ${message(error)}`);
      process.exitCode = 1;
    }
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
  case "issue": {
    const config = loadConfig(configPath);
    const flags = engineerFlags(config, args);
    if ("error" in flags) {
      console.error(flags.error);
      process.exitCode = 2;
      break;
    }
    const { choice } = flags;
    const [action, target, extra] = flags.args;
    const match = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(target ?? "");
    if (action !== "start" || match === null || extra !== undefined) {
      console.error(usage);
      process.exitCode = 2;
      break;
    }
    const number = Number(match[2]);
    const repository = config.repositories.find(
      (entry) => entry.toLowerCase() === match[1]!.toLowerCase(),
    );
    if (repository === undefined) {
      console.error(`${match[1]} isn't an enabled repository`);
      process.exitCode = 1;
      break;
    }
    const store = new Store(config.databasePath);
    const name = `${repository}#${number}`;
    const existing = store.issues(repository).find((issue) => issue.number === number);
    if (existing !== undefined) {
      const chose =
        choiceGiven(choice) && store.chooseEngineersForIssue(repository, number, choice);
      const chosen = chose ? ` ${chosenText(choice)}` : "";
      if (store.resumeIssue(repository, number)) {
        console.log(
          `Continued ${name}, with fresh retry counts.${chosen} The next sweep continues it.`,
        );
      } else if (chose) {
        console.log(`${name} keeps running.${chosen}`);
      } else {
        console.error(
          existing.pr === null
            ? `${name} is already running: ${existing.state}`
            : `${name}'s PR #${existing.pr} is open. Switchyard works on it as a labeled PR.`,
        );
        process.exitCode = 1;
      }
      break;
    }
    const github = new GitHub(config.githubApiUrl);
    try {
      const issue = await github.issue(repository, number);
      const missing = issueProblems(issue.body);
      const problem = issue.pullRequest
        ? "it's a pull request, not an issue"
        : !issue.open
          ? "it's closed"
          : missing.length > 0
            ? `its description lacks ${missing.join(" and ")}. Write it like a plan increment`
            : null;
      if (problem !== null) {
        console.error(`Couldn't start ${name}: ${problem}.`);
        process.exitCode = 1;
        break;
      }
      const { defaultBranch } = await github.repository(repository);
      store.startIssue({ repository, number, url: issue.url, defaultBranch, engineers: choice });
      const chosen = choiceText(config, choice);
      console.log(
        `Started ${name}${chosen === "" ? "" : ` with ${chosen}`}. ` +
          `The next sweep has an Implementer open its PR.`,
      );
    } catch (error) {
      console.error(`Couldn't start ${name}: ${message(error)}`);
      process.exitCode = 1;
    } finally {
      if (github.rateLimit !== null) store.recordRateLimit(github.rateLimit);
    }
    break;
  }
  case "plan": {
    const config = loadConfig(configPath);
    const flags = engineerFlags(config, args);
    if ("error" in flags) {
      console.error(flags.error);
      process.exitCode = 2;
      break;
    }
    const { choice } = flags;
    const [action, name, path, extra] = flags.args;
    const repository = config.repositories.find(
      (entry) => entry.toLowerCase() === name?.toLowerCase(),
    );
    const branch = path === undefined ? null : planBranch(path);
    if (
      !["start", "resume", "stop"].includes(action ?? "") ||
      branch === null ||
      extra !== undefined ||
      (action !== "start" && choiceGiven(choice))
    ) {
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
            : `Stopped ${path}. ${branch} and its PRs stay on GitHub, and Switchyard stops working ` +
                `on them unless they're labeled ${optInLabel}.`,
        );
      } else {
        console.error(
          `${path} isn't ${action === "resume" ? "a paused" : "a running"} plan in ${repository}`,
        );
        process.exitCode = 1;
      }
      break;
    }
    if (store.plans(repository).some((plan) => plan.branch === branch)) {
      if (choiceGiven(choice) && store.chooseEngineersForPlan(repository, branch, choice)) {
        console.log(`${path} keeps running. ${chosenText(choice)}`);
        break;
      }
      console.error(`${path} is already running in ${repository}`);
      process.exitCode = 1;
      break;
    }
    const github = new GitHub(config.githubApiUrl);
    try {
      const { defaultBranch, url } = await github.repository(repository);
      // Increment 1 reads the plan again when it starts. Reading it now catches a wrong path.
      const text = await github.file(repository, path!, defaultBranch);
      if (planIncrement(text, 1) === null) {
        throw new Error(`${path} on ${defaultBranch} has no "### 1. Title" increment`);
      }
      // A branch left by an earlier run, or by a start that failed after creating it, is never
      // adopted: it may hold that run's merged increments.
      await github.createBranch(repository, branch, defaultBranch).catch((error: unknown) => {
        if (!/Reference already exists/.test(String(error))) throw error;
        throw new Error(
          `${branch} already exists on GitHub. Delete it with ` +
            `\`git push origin --delete ${branch}\` and run plan start again`,
        );
      });
      store.startPlan({
        repository,
        branch,
        path: path!,
        url: `${url}/blob/${defaultBranch}/${path}`,
        defaultBranch,
        engineers: choice,
      });
      const chosen = choiceText(config, choice);
      console.log(
        `Created ${branch} from ${defaultBranch}${chosen === "" ? "" : ` with ${chosen}`}. ` +
          `The next sweep starts increment 1.`,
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
    process.exitCode = command === undefined ? 0 : 2;
}
