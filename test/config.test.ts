import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  choiceText,
  engineerFlags,
  fullEnvironments,
  loadConfig,
  roleEngineer,
} from "../src/config.ts";

const notifications = { channel: "exe", url: "https://notify.example/switchyard" };

function load(settings: Record<string, unknown>) {
  const directory = mkdtempSync(join(tmpdir(), "switchyard-config-"));
  const path = join(directory, "config.json");
  try {
    writeFileSync(
      path,
      JSON.stringify({
        githubApiUrl: "https://github.example",
        repositories: [],
        sweepIntervalSeconds: 60,
        databasePath: "/tmp/switchyard.db",
        environments: { vm: { rexServer: "ssh://user@engineer" } },
        engineerLogin: "engineer[bot]",
        operatorLogin: "octo-op",
        timeZone: "America/Chicago",
        engineers: { haiku: { provider: "claude", model: "haiku", environment: "vm" } },
        reviewer: "haiku",
        implementer: "haiku",
        notifications,
        ...settings,
      }),
    );
    return loadConfig(path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("notifications", () => {
  it.each([
    ["exe", notifications, notifications],
    ["slack", { channel: "slack", url: "https://slack.example/" }, null],
    [
      "telegram by chat ID",
      { channel: "telegram", url: "https://telegram.example/bot/", chatId: -1001234 },
      { channel: "telegram", url: "https://telegram.example/bot", chatId: -1001234 },
    ],
    [
      "telegram by username",
      { channel: "telegram", url: "https://telegram.example/bot", chatId: "@ops" },
      null,
    ],
    ["off", false, null],
  ])("go to %s", (_, setting, expected) => {
    expect(load({ notifications: setting }).notifications).toEqual(
      setting === false ? null : (expected ?? setting),
    );
  });

  it.each([
    ["they're missing", { notifications: undefined }, "notifications must be false or"],
    ["they're true", { notifications: true }, "notifications must be false or"],
    [
      "the channel is unknown",
      { notifications: { channel: "discord", url: "https://d.example" } },
      "notifications must be false or",
    ],
    [
      "the URL is missing",
      { notifications: { channel: "slack" } },
      "notifications.url must be a URL",
    ],
    [
      "the URL isn't one",
      { notifications: { channel: "exe", url: "notify" } },
      "notifications.url must be a URL",
    ],
    [
      "telegram has no chat",
      { notifications: { channel: "telegram", url: "https://telegram.example/bot" } },
      "notifications.chatId must name the Telegram chat",
    ],
    [
      "notifyUrl is still set",
      { notifications: false, notifyUrl: "https://notify.example" },
      'notifyUrl is now notifications: {"channel": "exe", "url": ...}',
    ],
  ])("are refused when %s", (_, settings, error) => {
    expect(() => load(settings)).toThrow(error);
  });
});

describe("engineers", () => {
  it("are defined by name, and each role names its default", () => {
    const engineers = {
      opus: {
        provider: "opencode",
        model: "gateway/claude-opus-5-5",
        effort: "high",
        environment: "vm",
      },
      luna: { provider: "codex", model: "gpt-6-luna", environment: "vm" },
    };
    const config = load({ engineers, reviewer: "luna", implementer: "opus" });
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
    expect(() => load({ ...settings })).toThrow(error);
  });

  it("refuse a role given as an engineer, the form before named engineers", () => {
    expect(() => load({ reviewer: { provider: "claude", model: "haiku" } })).toThrow(
      'reviewer must name an engineer in engineers, such as "haiku"',
    );
  });

  it.each([
    ["missing", undefined],
    ["empty", {}],
    ["a list", [{ provider: "claude", model: "haiku", environment: "vm" }]],
  ])("refuse engineers that are %s", (_, engineers) => {
    expect(() => load({ engineers })).toThrow("engineers must map names to engineers");
  });

  it("refuse an OpenCode model without a provider, naming the engineer and the expected form", () => {
    expect(() =>
      load({
        engineers: {
          haiku: { provider: "claude", model: "haiku", environment: "vm" },
          pickle: { provider: "opencode", model: "big-pickle", environment: "vm" },
        },
      }),
    ).toThrow("engineers.pickle.model must be PROVIDER/MODEL for OpenCode");
  });
});

describe("environments", () => {
  it("take every limit from the top level, with its defaults, unless they set their own", () => {
    const config = load({
      maxConcurrentTurns: 3,
      retentionDays: 7,
      environments: {
        vm: { rexServer: "ssh://user@engineer" },
        big: { rexServer: "ssh://user@big", maxConcurrentTurns: 8, minFreeDiskGiB: 50 },
      },
    });
    expect(config.environments).toEqual({
      vm: {
        rexServer: "ssh://user@engineer",
        maxConcurrentTurns: 3,
        retentionDays: 7,
        minFreeDiskGiB: 10,
      },
      big: {
        rexServer: "ssh://user@big",
        maxConcurrentTurns: 8,
        retentionDays: 7,
        minFreeDiskGiB: 50,
      },
    });
  });

  it("use the defaults without top-level limits", () => {
    expect(load({}).environments.vm).toEqual({
      rexServer: "ssh://user@engineer",
      maxConcurrentTurns: 2,
      retentionDays: 14,
      minFreeDiskGiB: 10,
    });
  });

  it.each([
    ["missing", { environments: undefined }, "environments must map names to environments"],
    ["empty", { environments: {} }, "environments must map names to environments"],
    ["without a Rex server", { environments: { vm: {} } }, "environments.vm.rexServer is required"],
    [
      "with a limit below 1",
      { environments: { vm: { rexServer: "ssh://a", maxConcurrentTurns: 0 } } },
      "environments.vm.maxConcurrentTurns must be an integer of at least 1",
    ],
  ])("are refused when %s", (_, settings, error) => {
    expect(() => load({ ...settings })).toThrow(error);
  });

  it.each([
    ["without an environment", { provider: "claude", model: "haiku" }],
    ["with an unknown environment", { provider: "claude", model: "haiku", environment: "big" }],
  ])("refuse an engineer %s, listing the environments", (_, haiku) => {
    expect(() => load({ engineers: { haiku } })).toThrow(
      "engineers.haiku.environment must name an environment in environments: vm",
    );
  });
});

describe("engineer VM settings", () => {
  it("load engineerLogin", () => {
    expect(load({}).engineerLogin).toBe("engineer[bot]");
  });

  it.each([
    ["agentRexServer", "environments.NAME.rexServer"],
    ["engineerRexServer", "environments.NAME.rexServer"],
    ["agentLogin", "engineerLogin"],
  ])("are refused under the old key %s, naming %s", (old, renamed) => {
    expect(() => load({ [old]: "x" })).toThrow(`${old} is now ${renamed}`);
  });
});

describe("choosing engineers for a run", () => {
  const config = load({
    engineers: {
      luna: { provider: "codex", model: "gpt-6-luna", environment: "vm" },
      opus: { provider: "claude", model: "opus", environment: "vm" },
    },
    reviewer: "luna",
    implementer: "opus",
  });

  it.each([
    ["no flags", ["o/r", "p.md"], { reviewer: null, implementer: null }],
    ["--reviewer", ["o/r", "--reviewer", "opus", "p.md"], { reviewer: "opus", implementer: null }],
    [
      "both flags",
      ["--implementer", "luna", "o/r", "--reviewer", "opus"],
      { reviewer: "opus", implementer: "luna" },
    ],
  ])("takes %s out of the arguments", (_, args, choice) => {
    expect(engineerFlags(config, args)).toEqual({
      args: args.filter((arg, i) => !arg.startsWith("--") && !args[i - 1]?.startsWith("--")),
      choice,
    });
  });

  it.each([
    [
      "an unknown engineer",
      ["--reviewer", "sonnet"],
      "sonnet isn't a configured engineer: luna, opus",
    ],
  ])("refuses %s and lists the configured engineers", (_, args, error) => {
    expect(engineerFlags(config, args)).toEqual({ error });
  });

  it("refuses a flag without a name", () => {
    expect(engineerFlags(config, ["--implementer"])).toEqual({
      error: "Option '--implementer <value>' argument missing",
    });
  });

  it.each([
    ["no choice", null, "reviewer", "luna"],
    ["no choice for the role", { reviewer: null, implementer: "luna" }, "reviewer", "luna"],
    ["the chosen engineer", { reviewer: "opus", implementer: null }, "reviewer", "opus"],
  ] as const)("runs a role with %s as the default or the choice", (_, choice, role, name) => {
    expect(roleEngineer(config, choice, role)).toBe(name);
  });

  it.each([
    [{ reviewer: null, implementer: null }, ""],
    [{ reviewer: "luna", implementer: "opus" }, ""],
    [{ reviewer: "opus", implementer: "opus" }, "reviewer opus"],
    [{ reviewer: "opus", implementer: "luna" }, "reviewer opus, implementer luna"],
  ])("shows only the choices that differ from the defaults: %j", (choice, text) => {
    expect(choiceText(config, choice)).toBe(text);
  });
});

describe("full environments", () => {
  const config = load({
    environments: {
      vm: { rexServer: "ssh://a", maxConcurrentTurns: 1 },
      big: { rexServer: "ssh://b", maxConcurrentTurns: 2 },
    },
    engineers: {
      luna: { provider: "codex", model: "gpt-6-luna", environment: "vm" },
      opus: { provider: "claude", model: "opus", environment: "big" },
    },
    reviewer: "luna",
    implementer: "opus",
  });
  const running = (...environments: (string | null)[]) =>
    environments.map((environment) => ({ environment }));

  it.each([
    ["no turns running", null, running(), { reviewer: null, implementer: null }],
    ["vm's one slot taken", null, running("vm"), { reviewer: "vm", implementer: null }],
    [
      "one of big's two slots taken",
      null,
      running("big", null),
      { reviewer: null, implementer: null },
    ],
    [
      "both of big's slots taken",
      null,
      running("big", "big"),
      { reviewer: null, implementer: "big" },
    ],
    [
      "the run's chosen reviewer in big, with big full",
      { reviewer: "opus", implementer: null },
      running("big", "big"),
      { reviewer: "big", implementer: "big" },
    ],
    [
      "a chosen engineer no longer configured",
      { reviewer: "gone", implementer: null },
      running("vm", "big", "big"),
      { reviewer: null, implementer: "big" },
    ],
  ] as const)("with %s", (_, choice, turns, full) => {
    expect(fullEnvironments(config, choice, turns)).toEqual(full);
  });
});
