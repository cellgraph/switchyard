import { readFileSync } from "node:fs";

export type Provider = "claude" | "codex" | "opencode";
/**
 * `effort` is passed through to the CLI. Without it, the model's default applies. An OpenCode
 * model is PROVIDER/MODEL, for any provider OpenCode knows on the engineer VM.
 */
export type Engineer = { provider: Provider; model: string; effort?: string };
export type MergeMethod = "squash" | "merge" | "rebase";

export type Config = {
  githubApiUrl: string;
  /** Where direct notifications go, or null when `notifications` turns them off. */
  notifyUrl: string | null;
  repositories: string[];
  sweepIntervalSeconds: number;
  databasePath: string;
  /** Rex server on the engineer VM, as `rex -S` takes it, e.g. ssh://user@host. */
  engineerRexServer: string;
  /** GitHub login that engineer reviews appear under. Only its reviews count as evidence. */
  engineerLogin: string;
  /** GitHub login that comments on PRs mention when a PR needs the operator. */
  operatorLogin: string;
  /** IANA time zone for notification and status times. */
  timeZone: string;
  /** Engineers by name. */
  engineers: Record<string, Engineer>;
  /** The engineer each role defaults to, by name. */
  reviewer: string;
  implementer: string;
  maxConcurrentTurns: number;
  turnTimeoutMinutes: number;
  /** Attempts per turn, the first included, before the workflow pauses. */
  maxAttempts: number;
  maxReviews: number;
  maxRevisions: number;
  /** How increment PRs merge into their plan branch. */
  mergeMethod: MergeMethod;
  /** Days that finished turn directories and Codex and OpenCode sessions stay on the engineer VM. */
  retentionDays: number;
  /** The operator is notified when the engineer VM's free disk falls below this. */
  minFreeDiskGiB: number;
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
  const integer = (key: string, min: number, fallback?: number): number => {
    const field = value[key] ?? fallback;
    return Number.isInteger(field) && (field as number) >= min
      ? (field as number)
      : fail(`${key} must be an integer of at least ${min}`);
  };
  const engineer = (key: string, field: unknown): Engineer => {
    const { provider, model, effort } = (
      typeof field === "object" && field !== null ? field : {}
    ) as { provider?: unknown; model?: unknown; effort?: unknown };
    if (
      !(provider === "claude" || provider === "codex" || provider === "opencode") ||
      typeof model !== "string" ||
      model === ""
    ) {
      fail(
        `${key} must be {"provider": "claude" | "codex" | "opencode", "model": "...", "effort"?: "..."}`,
      );
    }
    if (provider === "opencode" && !/^[^/]+\/./.test(model as string)) {
      fail(`${key}.model must be PROVIDER/MODEL for OpenCode, such as "opencode/big-pickle"`);
    }
    if (effort !== undefined && !(typeof effort === "string" && /^[a-z]+$/.test(effort))) {
      fail(`${key}.effort must be a level such as "high"`);
    }
    const parsed: Engineer = { provider: provider as Provider, model: model as string };
    if (typeof effort === "string") parsed.effort = effort;
    return parsed;
  };
  const engineersField = value.engineers;
  if (
    typeof engineersField !== "object" ||
    engineersField === null ||
    Array.isArray(engineersField) ||
    Object.keys(engineersField).length === 0
  ) {
    fail(
      'engineers must map names to engineers, such as {"NAME": {"provider": ..., "model": ...}}',
    );
  }
  const engineers: Record<string, Engineer> = {};
  for (const [name, field] of Object.entries(engineersField as Record<string, unknown>)) {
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
  for (const [old, renamed] of Object.entries({
    agentRexServer: "engineerRexServer",
    agentLogin: "engineerLogin",
  })) {
    if (old in value) fail(`${old} is now ${renamed}`);
  }
  const notifications = value.notifications ?? true;
  if (typeof notifications !== "boolean") fail("notifications must be true or false");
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
    notifyUrl: notifications ? text("notifyUrl") : null,
    repositories: repositories as string[],
    sweepIntervalSeconds: integer("sweepIntervalSeconds", 10),
    databasePath: text("databasePath"),
    engineerRexServer: text("engineerRexServer"),
    engineerLogin: text("engineerLogin"),
    operatorLogin,
    timeZone,
    engineers,
    reviewer: role("reviewer"),
    implementer: role("implementer"),
    maxConcurrentTurns: integer("maxConcurrentTurns", 1, 2),
    turnTimeoutMinutes: integer("turnTimeoutMinutes", 1, 45),
    maxAttempts: integer("maxAttempts", 1, 3),
    maxReviews: integer("maxReviews", 1, 6),
    maxRevisions: integer("maxRevisions", 1, 5),
    mergeMethod: mergeMethod as MergeMethod,
    retentionDays: integer("retentionDays", 1, 14),
    minFreeDiskGiB: integer("minFreeDiskGiB", 1, 10),
  };
}

/** The configured engineer with this name, or undefined if there's none. */
export function configuredEngineer(config: Config, name: string): Engineer | undefined {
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
  const rest: string[] = [];
  const choice: EngineerChoice = { reviewer: null, implementer: null };
  for (let i = 0; i < args.length; i++) {
    const role = { "--reviewer": "reviewer", "--implementer": "implementer" }[args[i]!] as
      keyof EngineerChoice | undefined;
    if (role === undefined) {
      rest.push(args[i]!);
      continue;
    }
    const name = args[++i];
    const configured = Object.keys(config.engineers).join(", ");
    if (name === undefined) return { error: `${args[i - 1]} needs an engineer: ${configured}` };
    if (configuredEngineer(config, name) === undefined) {
      return { error: `${name} isn't a configured engineer: ${configured}` };
    }
    choice[role] = name;
  }
  return { args: rest, choice };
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
