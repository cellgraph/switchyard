import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { NotificationChannel } from "./notify.ts";

export type Provider = "claude" | "codex" | "opencode";
/**
 * `effort` is passed through to the CLI. Without it, the model's default applies. An OpenCode
 * model is PROVIDER/MODEL, for any provider OpenCode knows on the engineer VM.
 */
export type Engineer = { provider: Provider; model: string; effort?: string };
/** An engineer in the configuration, with the environment its turns run in. */
export type ConfiguredEngineer = Engineer & { environment: string };
/** An engineer VM that turns run on, with its own limits. */
export type Environment = {
  /** Rex server on the engineer VM, as `rex -S` takes it, e.g. ssh://user@host. */
  rexServer: string;
  maxConcurrentTurns: number;
  /** Days that finished turn directories and Codex and OpenCode sessions stay on the VM. */
  retentionDays: number;
  /** The operator is notified when the VM's free disk falls below this. */
  minFreeDiskGiB: number;
};
export type MergeMethod = "squash" | "merge" | "rebase";

export type Config = {
  githubApiUrl: string;
  /** The channel direct notifications go to, or null when they're off. */
  notifications: NotificationChannel | null;
  repositories: string[];
  sweepIntervalSeconds: number;
  databasePath: string;
  /** Engineer VMs by name. */
  environments: Record<string, Environment>;
  /** GitHub login that engineer reviews appear under. Only its reviews count as evidence. */
  engineerLogin: string;
  /** GitHub login that comments on PRs mention when a PR needs the operator. */
  operatorLogin: string;
  /** IANA time zone for notification and status times. */
  timeZone: string;
  /** Engineers by name. */
  engineers: Record<string, ConfiguredEngineer>;
  /** The engineer each role defaults to, by name. */
  reviewer: string;
  implementer: string;
  turnTimeoutMinutes: number;
  /** Attempts per turn, the first included, before the workflow pauses. */
  maxAttempts: number;
  maxReviews: number;
  maxRevisions: number;
  /** How increment PRs merge into their plan branch. */
  mergeMethod: MergeMethod;
};

export function loadConfig(path: string): Config {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof raw !== "object" || raw === null) throw new Error(`${path}: expected an object`);
  const value = raw as Record<string, unknown>;
  const fail = (message: string): never => {
    throw new Error(`${path}: ${message}`);
  };
  const text = (key: string): string => {
    const field = value[key];
    return typeof field === "string" && field !== "" ? field : fail(`${key} is required`);
  };
  for (const [old, renamed] of Object.entries({
    agentRexServer: "environments.NAME.rexServer",
    engineerRexServer: "environments.NAME.rexServer",
    agentLogin: "engineerLogin",
    notifyUrl: `notifications: {"channel": "exe", "url": ...}`,
  })) {
    if (old in value) fail(`${old} is now ${renamed}`);
  }
  const whole = (key: string, field: unknown, min: number): number =>
    Number.isInteger(field) && (field as number) >= min
      ? (field as number)
      : fail(`${key} must be an integer of at least ${min}`);
  const integer = (key: string, min: number, fallback?: number): number =>
    whole(key, value[key] ?? fallback, min);
  const map = (key: string, example: string): Record<string, unknown> => {
    const field = value[key];
    if (
      typeof field !== "object" ||
      field === null ||
      Array.isArray(field) ||
      Object.keys(field).length === 0
    ) {
      fail(`${key} must map names to ${key}, such as {"NAME": ${example}}`);
    }
    return field as Record<string, unknown>;
  };
  // Set at the top level, these limits are every environment's default.
  const limits = {
    maxConcurrentTurns: integer("maxConcurrentTurns", 1, 2),
    retentionDays: integer("retentionDays", 1, 14),
    minFreeDiskGiB: integer("minFreeDiskGiB", 1, 10),
  };
  const environments: Record<string, Environment> = {};
  for (const [name, field] of Object.entries(
    map("environments", '{"rexServer": "ssh://user@host"}'),
  )) {
    const key = `environments.${name}`;
    const own = (typeof field === "object" && field !== null ? field : {}) as Record<
      string,
      unknown
    >;
    const { rexServer } = own;
    if (typeof rexServer !== "string" || rexServer === "") fail(`${key}.rexServer is required`);
    const limit = (setting: keyof typeof limits) =>
      own[setting] === undefined ? limits[setting] : whole(`${key}.${setting}`, own[setting], 1);
    environments[name] = {
      rexServer: rexServer as string,
      maxConcurrentTurns: limit("maxConcurrentTurns"),
      retentionDays: limit("retentionDays"),
      minFreeDiskGiB: limit("minFreeDiskGiB"),
    };
  }
  const engineer = (key: string, field: unknown): ConfiguredEngineer => {
    const { provider, model, effort, environment } = (
      typeof field === "object" && field !== null ? field : {}
    ) as { provider?: unknown; model?: unknown; effort?: unknown; environment?: unknown };
    if (
      !(provider === "claude" || provider === "codex" || provider === "opencode") ||
      typeof model !== "string" ||
      model === ""
    ) {
      fail(
        `${key} must be {"provider": "claude" | "codex" | "opencode", "model": "...", ` +
          `"effort"?: "...", "environment": "..."}`,
      );
    }
    if (provider === "opencode" && !/^[^/]+\/./.test(model as string)) {
      fail(`${key}.model must be PROVIDER/MODEL for OpenCode, such as "opencode/big-pickle"`);
    }
    if (effort !== undefined && !(typeof effort === "string" && /^[a-z]+$/.test(effort))) {
      fail(`${key}.effort must be a level such as "high"`);
    }
    if (typeof environment !== "string" || !Object.hasOwn(environments, environment)) {
      fail(
        `${key}.environment must name an environment in environments: ` +
          Object.keys(environments).join(", "),
      );
    }
    const parsed: ConfiguredEngineer = {
      provider: provider as Provider,
      model: model as string,
      environment: environment as string,
    };
    if (typeof effort === "string") parsed.effort = effort;
    return parsed;
  };
  const engineers: Record<string, ConfiguredEngineer> = {};
  for (const [name, field] of Object.entries(
    map("engineers", '{"provider": ..., "model": ..., "environment": ...}'),
  )) {
    engineers[name] = engineer(`engineers.${name}`, field);
  }
  const role = (key: "reviewer" | "implementer"): string => {
    const name = value[key];
    if (typeof name !== "string") {
      return fail(
        `${key} must name an engineer in engineers, such as "${Object.keys(engineers)[0]}"`,
      );
    }
    if (!Object.hasOwn(engineers, name)) {
      fail(
        `${key} names the engineer ${name}, which isn't in engineers: ${Object.keys(engineers).join(", ")}`,
      );
    }
    return name;
  };
  const notifications = ((): NotificationChannel | null => {
    const field = value.notifications;
    if (field === false) return null;
    const shape = `notifications must be false or {"channel": "exe", "telegram" or "slack", "url": ...}`;
    if (typeof field !== "object" || field === null || Array.isArray(field)) return fail(shape);
    const settings = field as Record<string, unknown>;
    const url = settings.url;
    if (typeof url !== "string" || !URL.canParse(url))
      return fail("notifications.url must be a URL");
    switch (settings.channel) {
      case "exe":
        return { channel: "exe", url };
      case "slack":
        return { channel: "slack", url };
      case "telegram": {
        const chatId = settings.chatId;
        if (!(typeof chatId === "string" && chatId !== "") && !Number.isInteger(chatId)) {
          return fail("notifications.chatId must name the Telegram chat, by ID or @username");
        }
        return {
          channel: "telegram",
          url: url.replace(/\/+$/, ""),
          chatId: chatId as string | number,
        };
      }
      default:
        return fail(shape);
    }
  })();
  const mergeMethod = value.mergeMethod ?? "squash";
  if (mergeMethod !== "squash" && mergeMethod !== "merge" && mergeMethod !== "rebase") {
    fail(`mergeMethod must be "squash", "merge" or "rebase"`);
  }
  const repositories = value.repositories;
  if (
    !Array.isArray(repositories) ||
    !repositories.every((name) => typeof name === "string" && /^[\w.-]+\/[\w.-]+$/.test(name))
  ) {
    fail("repositories must be a list of OWNER/REPO names");
  }
  const operatorLogin = text("operatorLogin");
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(operatorLogin)) {
    fail("operatorLogin must be a GitHub login, without @");
  }
  const timeZone = text("timeZone");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    fail(`timeZone ${timeZone} is not a known time zone`);
  }
  return {
    githubApiUrl: text("githubApiUrl").replace(/\/+$/, ""),
    notifications,
    repositories: repositories as string[],
    sweepIntervalSeconds: integer("sweepIntervalSeconds", 10),
    databasePath: text("databasePath"),
    environments,
    engineerLogin: text("engineerLogin"),
    operatorLogin,
    timeZone,
    engineers,
    reviewer: role("reviewer"),
    implementer: role("implementer"),
    turnTimeoutMinutes: integer("turnTimeoutMinutes", 1, 45),
    maxAttempts: integer("maxAttempts", 1, 3),
    maxReviews: integer("maxReviews", 1, 6),
    maxRevisions: integer("maxRevisions", 1, 5),
    mergeMethod: mergeMethod as MergeMethod,
  };
}

/** The configured engineer with this name, or undefined if there's none. */
export function configuredEngineer(config: Config, name: string): ConfiguredEngineer | undefined {
  return Object.hasOwn(config.engineers, name) ? config.engineers[name] : undefined;
}

/** The engineers the operator chose for a plan or issue run. Null means the role's default. */
export type EngineerChoice = { reviewer: string | null; implementer: string | null };

/**
 * Takes `--reviewer NAME` and `--implementer NAME` out of a command's arguments. Returns the
 * remaining arguments and the choice, or why the flags are refused.
 */
export function engineerFlags(
  config: Config,
  args: string[],
): { args: string[]; choice: EngineerChoice } | { error: string } {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: { reviewer: { type: "string" }, implementer: { type: "string" } },
    });
  } catch (error) {
    return { error: (error as Error).message };
  }
  const { reviewer = null, implementer = null } = parsed.values;
  for (const name of [reviewer, implementer]) {
    if (name !== null && configuredEngineer(config, name) === undefined) {
      const configured = Object.keys(config.engineers).join(", ");
      return { error: `${name} isn't a configured engineer: ${configured}` };
    }
  }
  return { args: parsed.positionals, choice: { reviewer, implementer } };
}

/** The engineer a role runs as in a run with this choice: the chosen one, or the default. */
export function roleEngineer(
  config: Config,
  choice: EngineerChoice | null,
  role: keyof EngineerChoice,
): string {
  return choice?.[role] ?? config[role];
}

/** The chosen engineers that differ from the defaults, such as `reviewer luna`, or "". */
export function choiceText(
  defaults: { reviewer: string; implementer: string },
  choice: EngineerChoice,
): string {
  return (["reviewer", "implementer"] as const)
    .filter((role) => choice[role] !== null && choice[role] !== defaults[role])
    .map((role) => `${role} ${choice[role]}`)
    .join(", ");
}

/**
 * For each role in a run with this choice, the environment its engineer runs in if that
 * environment has no free turn slot, or else null. A chosen engineer that's no longer configured
 * has no environment, so its turn isn't held back: it starts and fails at once.
 */
export function fullEnvironments(
  config: Config,
  choice: EngineerChoice | null,
  running: { environment: string | null }[],
): Record<keyof EngineerChoice, string | null> {
  const full = (role: keyof EngineerChoice) => {
    const name = configuredEngineer(config, roleEngineer(config, choice, role))?.environment;
    if (name === undefined) return null;
    const used = running.filter((turn) => turn.environment === name).length;
    return used >= config.environments[name]!.maxConcurrentTurns ? name : null;
  };
  return { reviewer: full("reviewer"), implementer: full("implementer") };
}
