import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// No configuration, database or credentials: a config path that doesn't exist and an empty home.
const empty = mkdtempSync(join(tmpdir(), "switchyard-cli-"));
const run = (...args: string[]) =>
  execFileSync(process.execPath, ["src/main.ts", ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: empty, SWITCHYARD_CONFIG: join(empty, "missing.json") },
  });

describe("guide and help", () => {
  it("prints the guide file without configuration", () => {
    expect(run("guide")).toBe(readFileSync("docs/guide.md", "utf8"));
  });

  it("points help to the guide, and the guide covers every command help lists", () => {
    const help = run("help");
    expect(help).toContain("switchyard guide");
    const commands = [...help.matchAll(/^ {2}([a-z]+(?: [a-z]+)?)(?: |$)/gm)].map((m) => m[1]);
    expect(commands).toEqual(
      expect.arrayContaining(["guide", "help", "status", "resume", "plan start", "plan stop"]),
    );
    const guide = run("guide");
    for (const command of commands) expect(guide).toContain(`### \`switchyard ${command}`);
  });
});
