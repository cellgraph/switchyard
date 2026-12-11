import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

const notifyUrl = "https://notify.example/switchyard";

function load(settings: Record<string, unknown>) {
  const path = join(mkdtempSync(join(tmpdir(), "switchyard-config-")), "config.json");
  const agent = { provider: "claude", model: "haiku" };
  writeFileSync(
    path,
    JSON.stringify({
      githubApiUrl: "https://github.example",
      repositories: [],
      sweepIntervalSeconds: 60,
      databasePath: "/tmp/switchyard.db",
      agentRexServer: "ssh://user@agent",
      agentLogin: "agent[bot]",
      operatorLogin: "octo-op",
      timeZone: "America/Chicago",
      reviewer: agent,
      implementer: agent,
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
