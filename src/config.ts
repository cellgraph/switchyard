import { readFileSync } from "node:fs";

export type Config = {
  githubApiUrl: string;
  notifyUrl: string;
  repositories: string[];
  sweepIntervalSeconds: number;
  databasePath: string;
};

export function loadConfig(path: string): Config {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof raw !== "object" || raw === null) throw new Error(`${path}: expected an object`);
  const value = raw as Record<string, unknown>;
  const text = (key: string) => {
    const field = value[key];
    if (typeof field !== "string" || field === "") throw new Error(`${path}: ${key} is required`);
    return field;
  };
  const repositories = value.repositories;
  if (
    !Array.isArray(repositories) ||
    !repositories.every((name) => typeof name === "string" && /^[\w.-]+\/[\w.-]+$/.test(name))
  ) {
    throw new Error(`${path}: repositories must be a list of OWNER/REPO names`);
  }
  const interval = value.sweepIntervalSeconds;
  if (!Number.isInteger(interval) || (interval as number) < 10) {
    throw new Error(`${path}: sweepIntervalSeconds must be an integer of at least 10`);
  }
  return {
    githubApiUrl: text("githubApiUrl").replace(/\/+$/, ""),
    notifyUrl: text("notifyUrl"),
    repositories,
    sweepIntervalSeconds: interval as number,
    databasePath: text("databasePath"),
  };
}
