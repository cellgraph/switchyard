import { readFileSync } from "node:fs";

/** Versions of the agent VM's tools: the release's pins, or what the agent VM runs. */
export type Versions = { rex: string; claudeCode: string; codex: string };
/** The release the controller runs, as scripts/deploy records it. */
export type Release = { release: string; commit: string };
/** The agent VM's versions, or why they couldn't be read. */
export type AgentVersions = Versions | { error: string };

const names: Record<keyof Versions, string> = {
  rex: "Rex",
  claudeCode: "Claude Code",
  codex: "Codex",
};

/** Parses scripts/versions, the KEY=VALUE file the deploy and provisioning scripts source. */
export function parsePins(text: string): Versions {
  const values = new Map<string, string>();
  for (const line of text.split("\n")) {
    const match = /^([A-Z_]+)=(\S+)$/.exec(line.trim());
    if (match !== null) values.set(match[1]!, match[2]!);
  }
  const value = (key: string) => {
    const found = values.get(key);
    if (found === undefined) throw new Error(`scripts/versions has no ${key}`);
    return found;
  };
  return { rex: value("REX"), claudeCode: value("CLAUDE_CODE"), codex: value("CODEX") };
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
 * `codex-cli 0.173.0`. Output without a version, such as a missing command's error, is kept
 * whole, so it shows up as a difference from the pin.
 */
export function cliVersion(line: string): string {
  return /\d+\.\d+\.\d+[\w.+-]*/.exec(line)?.[0] ?? line.trim();
}

/** Each of the agent VM's versions that differs from its pin, such as `Codex 0.1.0 (pinned 0.2.0)`. */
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
 * Why a deployed controller fails its check against the EXPECTED release, or nothing when it
 * passes. `repositories` comes from a fresh read of GitHub.
 */
export function checkProblems(
  report: {
    release: Release | null;
    pins: Versions;
    agentVersions: AgentVersions;
    repositories: { repository: string; error: string | null }[];
  },
  expected: string,
): string[] {
  const problems: string[] = [];
  if (report.release === null) {
    problems.push(`The controller has no release record. Deploy ${expected} with scripts/deploy`);
  } else if (report.release.release !== expected) {
    problems.push(
      `The controller runs ${report.release.release} (${report.release.commit.slice(0, 12)}), ` +
        `not ${expected}`,
    );
  }
  for (const repo of report.repositories) {
    if (repo.error !== null) problems.push(`Couldn't read ${repo.repository}: ${repo.error}`);
  }
  if ("error" in report.agentVersions) {
    problems.push(`Couldn't reach the agent VM through Rex: ${report.agentVersions.error}`);
  } else {
    const differences = versionDifferences(report.agentVersions, report.pins);
    if (differences.length > 0) {
      problems.push(
        `The agent VM's versions differ from the release's pins: ${differences.join(", ")}. ` +
          `Re-provision it with scripts/provision-agent from a checkout of ${expected}`,
      );
    }
  }
  return problems;
}
