import { readFileSync } from "node:fs";

export type Provider = "claude" | "codex";
export type Agent = { provider: Provider; model: string };
export type MergeMethod = "squash" | "merge" | "rebase";

export type Config = {
  githubApiUrl: string;
  notifyUrl: string;
  repositories: string[];
  sweepIntervalSeconds: number;
  databasePath: string;
  /** Rex server on the agent VM, as `rex -S` takes it, e.g. ssh://user@host. */
  agentRexServer: string;
  /** GitHub login that agent reviews appear under. Only its reviews count as evidence. */
  agentLogin: string;
  /** IANA time zone for notification times. */
  timeZone: string;
  reviewer: Agent;
  implementer: Agent;
  maxConcurrentTurns: number;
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
  const integer = (key: string, min: number, fallback?: number): number => {
    const field = value[key] ?? fallback;
    return Number.isInteger(field) && (field as number) >= min
      ? (field as number)
      : fail(`${key} must be an integer of at least ${min}`);
  };
  const agent = (key: string): Agent => {
    const field = value[key] as { provider?: unknown; model?: unknown } | undefined;
    const provider = field?.provider;
    const model = field?.model;
    return (provider === "claude" || provider === "codex") &&
      typeof model === "string" &&
      model !== ""
      ? { provider, model }
      : fail(`${key} must be {"provider": "claude" | "codex", "model": "..."}`);
  };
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
  const timeZone = text("timeZone");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    fail(`timeZone ${timeZone} is not a known time zone`);
  }
  return {
    githubApiUrl: text("githubApiUrl").replace(/\/+$/, ""),
    notifyUrl: text("notifyUrl"),
    repositories: repositories as string[],
    sweepIntervalSeconds: integer("sweepIntervalSeconds", 10),
    databasePath: text("databasePath"),
    agentRexServer: text("agentRexServer"),
    agentLogin: text("agentLogin"),
    timeZone,
    reviewer: agent("reviewer"),
    implementer: agent("implementer"),
    maxConcurrentTurns: integer("maxConcurrentTurns", 1, 2),
    turnTimeoutMinutes: integer("turnTimeoutMinutes", 1, 45),
    maxAttempts: integer("maxAttempts", 1, 3),
    maxReviews: integer("maxReviews", 1, 6),
    maxRevisions: integer("maxRevisions", 1, 5),
    mergeMethod: mergeMethod as MergeMethod,
  };
}
