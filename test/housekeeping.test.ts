import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { housekeeping } from "../src/rex.ts";

describe("housekeeping", () => {
  it("removes old turn directories and session records, keeping running turns, resumed sessions and memory", () => {
    const home = mkdtempSync(join(tmpdir(), "switchyard-home-"));
    const old = new Date(Date.now() - 3 * 60 * 60_000);
    const write = (path: string) => {
      mkdirSync(dirname(join(home, path)), { recursive: true });
      writeFileSync(join(home, path), "");
      utimesSync(join(home, path), old, old);
    };
    write("switchyard-turn-old/output");
    write("switchyard-turn-running/output");
    write(".claude/projects/p/session.jsonl");
    write(".claude/projects/p/session/tool-results/old.txt");
    write(".claude/projects/p/moved.jsonl.superseded-1700000000000");
    write(".claude/projects/p/resumed/tool-results/old.txt");
    writeFileSync(join(home, ".claude/projects/p/resumed.jsonl"), "");
    write(".claude/projects/p/memory/MEMORY.md");
    for (const directory of ["switchyard-turn-old", "switchyard-turn-running"]) {
      utimesSync(join(home, directory), old, old);
    }
    mkdirSync(join(home, "switchyard-turn-new"));

    const output = execFileSync("bash", ["-c", housekeeping(60, ["switchyard-turn-running"])], {
      env: { ...process.env, HOME: home },
      encoding: "utf8",
    });

    expect(output).toMatch(/^1 2 \d+\n$/);
    expect(existsSync(join(home, "switchyard-turn-old"))).toBe(false);
    expect(existsSync(join(home, "switchyard-turn-running"))).toBe(true);
    expect(existsSync(join(home, "switchyard-turn-new"))).toBe(true);
    expect(existsSync(join(home, ".claude/projects/p/session.jsonl"))).toBe(false);
    expect(existsSync(join(home, ".claude/projects/p/session"))).toBe(false);
    expect(existsSync(join(home, ".claude/projects/p/moved.jsonl.superseded-1700000000000"))).toBe(
      false,
    );
    expect(existsSync(join(home, ".claude/projects/p/resumed/tool-results/old.txt"))).toBe(true);
    expect(existsSync(join(home, ".claude/projects/p/memory/MEMORY.md"))).toBe(true);
  });
});
