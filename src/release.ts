import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

/** Versions of the engineer VM's tools: the release's pins, or what the engineer VM runs. */
export type Versions = { rex: string; claudeCode: string; codex: string; opencode: string };
/** The release the dispatcher runs, as scripts/deploy records it. */
export type Release = { release: string; commit: string };
/** An engineer VM's versions, or why they couldn't be read. */
export type EngineerVersions = Versions | { error: string };

const names: Record<keyof Versions, string> = {
  rex: "Rex",
  claudeCode: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
};

/** Parses scripts/versions, the KEY=VALUE file the deploy and provisioning scripts source. */
export function parsePins(text: string): Versions {
  const values = parseEnv(text);
  const value = (key: string) => {
    const found = values[key];
    if (found === undefined) throw new Error(`scripts/versions has no ${key}`);
    return found;
  };
  return {
    rex: value("REX"),
    claudeCode: value("CLAUDE_CODE"),
    codex: value("CODEX"),
    opencode: value("OPENCODE"),
  };
}

/** The pins this copy of Switchyard was released with. */
export function readPins(): Versions {
  return parsePins(readFileSync(new URL("../scripts/versions", import.meta.url), "utf8"));
}

/** The release recorded by scripts/deploy, or null for a copy it didn't deploy. */
export function readRelease(): Release | null {
  let text: string;
  try {
    text = readFileSync(new URL("../release.json", import.meta.url), "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return null;
    throw error;
  }
  return JSON.parse(text) as Release;
}

/**
 * The version in a CLI's `--version` line, such as `2.1.335 (Claude Code)` or
 * `codex-cli 0.173.0` or `opencode v2.4.3`. Output without a version, such as a missing command's error, is kept
 * whole, so it shows up as a difference from the pin.
 */
export function cliVersion(line: string): string {
  return /\d+\.\d+\.\d+[\w.+-]*/.exec(line)?.[0] ?? line.trim();
}

/** Each of the engineer VM's versions that differs from its pin, such as `Codex 0.1.0 (pinned 0.2.0)`. */
export function versionDifferences(versions: Versions, pins: Versions): string[] {
  return (Object.keys(names) as (keyof Versions)[])
    .filter((key) => versions[key] !== pins[key])
    .map((key) => `${names[key]} ${versions[key] || "missing"} (pinned ${pins[key]})`);
}

export function versionsText(versions: Versions): string {
  return (Object.keys(names) as (keyof Versions)[])
    .map((key) => `${names[key]} ${versions[key]}`)
    .join(", ");
}

/**
 * Why a deployed dispatcher fails its check against the EXPECTED release, or nothing when it
 * passes. `repositories` comes from a fresh read of GitHub.
 */
export function checkProblems(
  report: {
    release: Release | null;
    pins: Versions;
    environments: { name: string; versions: EngineerVersions }[];
    repositories: { repository: string; error: string | null }[];
  },
  expected: string,
): string[] {
  const problems: string[] = [];
  if (report.release === null) {
    problems.push(`The dispatcher has no release record. Deploy ${expected} with scripts/deploy`);
  } else if (report.release.release !== expected) {
    problems.push(
      `The dispatcher runs ${report.release.release} (${report.release.commit.slice(0, 12)}), ` +
        `not ${expected}`,
    );
  }
  for (const repo of report.repositories) {
    if (repo.error !== null) problems.push(`Couldn't read ${repo.repository}: ${repo.error}`);
  }
  for (const { name, versions } of report.environments) {
    if ("error" in versions) {
      problems.push(`Couldn't reach environment ${name} through Rex: ${versions.error}`);
      continue;
    }
    const differences = versionDifferences(versions, report.pins);
    if (differences.length > 0) {
      problems.push(
        `Environment ${name}'s versions differ from the release's pins: ${differences.join(", ")}. ` +
          `Re-provision its engineer VM with scripts/provision-engineer from a checkout of ${expected}`,
      );
    }
  }
  return problems;
}
