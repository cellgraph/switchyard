import { describe, expect, it } from "vitest";
import { checkProblems, cliVersion, parsePins, readPins } from "../src/release.ts";

const pins = {
  rex: "1.0.1-preview.1",
  claudeCode: "2.1.335",
  codex: "0.173.0",
  opencode: "2.4.3",
};
const deployed = { release: "v0.2.0", commit: "0123456789abcdef0123456789abcdef01234567" };
const read = { repository: "cellgraph/switchyard", error: null };

describe("pins", () => {
  it("reads the pins that the deploy and provisioning scripts source", () => {
    expect(readPins()).toEqual({
      rex: expect.stringMatching(/^\d+\.\d+\.\d+/),
      claudeCode: expect.stringMatching(/^\d+\.\d+\.\d+$/),
      codex: expect.stringMatching(/^\d+\.\d+\.\d+$/),
      opencode: expect.stringMatching(/^\d+\.\d+\.\d+$/),
    });
  });

  it("fails when a pin is missing", () => {
    expect(() => parsePins("REX=1.0.0\nCODEX=0.1.0\n")).toThrow("no CLAUDE_CODE");
  });
});

describe("cliVersion", () => {
  it.each([
    ["2.1.335 (Claude Code)", "2.1.335"],
    ["codex-cli 0.173.0", "0.173.0"],
    ["opencode v2.4.3", "2.4.3"],
    ["bash: line 1: codex: command not found", "bash: line 1: codex: command not found"],
  ])("reads %j as %j", (line, version) => {
    expect(cliVersion(line)).toBe(version);
  });
});

describe("checkProblems", () => {
  const fine = [{ name: "fast", versions: pins }];
  it.each([
    {
      name: "passes when everything matches",
      report: { release: deployed, environments: fine, repositories: [read] },
      problems: [],
    },
    {
      name: "fails on another release",
      report: {
        release: { ...deployed, release: "v0.1.0" },
        environments: fine,
        repositories: [read],
      },
      problems: ["The dispatcher runs v0.1.0 (0123456789ab), not v0.2.0"],
    },
    {
      name: "fails without a release record",
      report: { release: null, environments: fine, repositories: [read] },
      problems: ["The dispatcher has no release record. Deploy v0.2.0 with scripts/deploy"],
    },
    {
      name: "fails when a repository can't be read",
      report: {
        release: deployed,
        environments: fine,
        repositories: [read, { repository: "cellgraph/other", error: "GitHub returned 404" }],
      },
      problems: ["Couldn't read cellgraph/other: GitHub returned 404"],
    },
    {
      name: "fails, naming the environment, when one can't be reached",
      report: {
        release: deployed,
        environments: [...fine, { name: "slow", versions: { error: "timeout" } }],
        repositories: [read],
      },
      problems: ["Couldn't reach environment slow through Rex: timeout"],
    },
    {
      name: "fails and says to re-provision when an environment's versions differ",
      report: {
        release: deployed,
        environments: [
          ...fine,
          {
            name: "slow",
            versions: { ...pins, rex: "1.0.0-preview.3", codex: "", opencode: "2.4.2" },
          },
        ],
        repositories: [read],
      },
      problems: [
        "Environment slow's versions differ from the release's pins: Rex 1.0.0-preview.3 " +
          "(pinned 1.0.1-preview.1), Codex missing (pinned 0.173.0), OpenCode 2.4.2 (pinned " +
          "2.4.3). Re-provision its engineer VM with " +
          "scripts/provision-engineer from a checkout of v0.2.0",
      ],
    },
  ])("$name", ({ report, problems }) => {
    expect(checkProblems({ ...report, pins }, "v0.2.0")).toEqual(problems);
  });
});
