import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

const notifyUrl = "https://notify.example/switchyard";

function load(settings: Record<string, unknown>) {
  const path = join(mkdtempSync(join(tmpdir(), "switchyard-config-")), "config.json");
  writeFileSync(
    path,
    JSON.stringify({
      githubApiUrl: "https://github.example",
      repositories: [],
      sweepIntervalSeconds: 60,
      databasePath: "/tmp/switchyard.db",
      engineerRexServer: "ssh://user@engineer",
      engineerLogin: "engineer[bot]",
      operatorLogin: "octo-op",
      timeZone: "America/Chicago",
      engineers: { haiku: { provider: "claude", model: "haiku" } },
      reviewer: "haiku",
      implementer: "haiku",
      ...settings,
    }),
  );
  return loadConfig(path);
}

describe("notifications", () => {
  it.each([
    ["on by default", { notifyUrl }, notifyUrl],
    ["on", { notifications: true, notifyUrl }, notifyUrl],
    ["off", { notifications: false, notifyUrl }, null],
    ["off without notifyUrl", { notifications: false }, null],
  ])("are %s", (_, settings, expected) => {
    expect(load(settings).notifyUrl).toBe(expected);
  });

  it.each([
    ["notifyUrl is missing while they're on", {}, "notifyUrl is required"],
    ["the setting isn't a boolean", { notifications: "off", notifyUrl }, "must be true or false"],
  ])("are refused when %s", (_, settings, error) => {
    expect(() => load(settings)).toThrow(error);
  });
});

describe("engineers", () => {
  it("are defined by name, and each role names its default", () => {
    const engineers = {
      opus: { provider: "opencode", model: "gateway/claude-opus-5-5", effort: "high" },
      luna: { provider: "codex", model: "gpt-6-luna" },
    };
    const config = load({ notifyUrl, engineers, reviewer: "luna", implementer: "opus" });
    expect(config.engineers).toEqual(engineers);
    expect(config.reviewer).toBe("luna");
    expect(config.implementer).toBe("opus");
  });

  it.each([
    [
      "reviewer",
      { reviewer: "sonnet" },
      "reviewer names the engineer sonnet, which isn't in engineers: haiku",
    ],
    [
      "implementer",
      { implementer: "sonnet" },
      "implementer names the engineer sonnet, which isn't in engineers: haiku",
    ],
    ["reviewer", { reviewer: "toString" }, "reviewer names the engineer toString"],
  ])("refuse a %s that names an unknown engineer, naming both", (_, settings, error) => {
    expect(() => load({ notifyUrl, ...settings })).toThrow(error);
  });

  it("refuse a role given as an engineer, the form before named engineers", () => {
    expect(() => load({ notifyUrl, reviewer: { provider: "claude", model: "haiku" } })).toThrow(
      'reviewer must name an engineer in engineers, such as "haiku"',
    );
  });

  it.each([
    ["missing", undefined],
    ["empty", {}],
    ["a list", [{ provider: "claude", model: "haiku" }]],
  ])("refuse engineers that are %s", (_, engineers) => {
    expect(() => load({ notifyUrl, engineers })).toThrow("engineers must map names to engineers");
  });

  it("refuse an OpenCode model without a provider, naming the engineer and the expected form", () => {
    expect(() =>
      load({
        notifyUrl,
        engineers: {
          haiku: { provider: "claude", model: "haiku" },
          pickle: { provider: "opencode", model: "big-pickle" },
        },
      }),
    ).toThrow("engineers.pickle.model must be PROVIDER/MODEL for OpenCode");
  });
});

describe("engineer VM settings", () => {
  it("load from engineerRexServer and engineerLogin", () => {
    const config = load({ notifyUrl });
    expect(config.engineerRexServer).toBe("ssh://user@engineer");
    expect(config.engineerLogin).toBe("engineer[bot]");
  });

  it.each([
    ["agentRexServer", "engineerRexServer"],
    ["agentLogin", "engineerLogin"],
  ])("are refused under the old key %s, naming %s", (old, renamed) => {
    expect(() => load({ notifyUrl, [old]: "x" })).toThrow(`${old} is now ${renamed}`);
  });
});
