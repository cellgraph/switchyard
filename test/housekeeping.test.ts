import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { housekeeping } from "../src/rex.ts";

const id = "0199a213-81c0-7800-8aa1-bbab2a035a53";

describe("housekeeping", () => {
  it("removes old turn directories and session records, keeping running turns and memory", () => {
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
    write(".claude/projects/p/memory/MEMORY.md");
    write(`.codex/sessions/2026/01/01/rollout-2026-01-01T00-00-00-${id}.jsonl`);
    for (const directory of ["switchyard-turn-old", "switchyard-turn-running"]) {
      utimesSync(join(home, directory), old, old);
    }
    mkdirSync(join(home, "switchyard-turn-new"));
    mkdirSync(join(home, "bin"));
    writeFileSync(join(home, "bin/codex"), `#!/bin/sh\necho "$*" >> "$HOME/codex.log"\n`);
    chmodSync(join(home, "bin/codex"), 0o755);

    const output = execFileSync("bash", ["-c", housekeeping(60, ["switchyard-turn-running"])], {
      env: { ...process.env, HOME: home, PATH: `${join(home, "bin")}:${process.env.PATH}` },
      encoding: "utf8",
    });

    expect(output).toMatch(/^1 2 \d+\n$/);
    expect(existsSync(join(home, "switchyard-turn-old"))).toBe(false);
    expect(existsSync(join(home, "switchyard-turn-running"))).toBe(true);
    expect(existsSync(join(home, "switchyard-turn-new"))).toBe(true);
    expect(existsSync(join(home, ".claude/projects/p/session.jsonl"))).toBe(false);
    expect(existsSync(join(home, ".claude/projects/p/memory/MEMORY.md"))).toBe(true);
    expect(readFileSync(join(home, "codex.log"), "utf8")).toBe(`delete --force ${id}\n`);
  });
});
