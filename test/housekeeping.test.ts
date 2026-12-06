import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { housekeeping } from "../src/rex.ts";

describe("housekeeping", () => {
  it("removes old turn directories and Codex sessions, keeping running turns and Claude Code's sessions", () => {
    const home = mkdtempSync(join(tmpdir(), "switchyard-home-"));
    const old = new Date(Date.now() - 3 * 60 * 60_000);
    const write = (path: string) => {
      mkdirSync(dirname(join(home, path)), { recursive: true });
      writeFileSync(join(home, path), "");
      utimesSync(join(home, path), old, old);
    };
    const oldId = "019a0000-0000-7000-8000-000000000001";
    const newId = "019a0000-0000-7000-8000-000000000002";
    write("switchyard-turn-old/output");
    write("switchyard-turn-running/output");
    write(".claude/projects/p/session.jsonl");
    write(`.codex/sessions/2026/01/01/rollout-2026-01-01T00-00-00-${oldId}.jsonl`);
    writeFileSync(
      join(home, `.codex/sessions/2026/01/01/rollout-2026-01-01T00-00-00-${newId}.jsonl`),
      "",
    );
    for (const directory of ["switchyard-turn-old", "switchyard-turn-running"]) {
      utimesSync(join(home, directory), old, old);
    }
    mkdirSync(join(home, "switchyard-turn-new"));
    // Stands in for `codex delete --force ID`, which removes the session's rollouts.
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "codex"),
      '#!/usr/bin/env bash\nfind ~/.codex -name "rollout-*-$3.jsonl" -delete\n',
    );
    chmodSync(join(bin, "codex"), 0o755);

    const output = execFileSync("bash", ["-c", housekeeping(60, ["switchyard-turn-running"])], {
      env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` },
      encoding: "utf8",
    });

    expect(output).toBe("1 1\n");
    expect(existsSync(join(home, "switchyard-turn-old"))).toBe(false);
    expect(existsSync(join(home, "switchyard-turn-running"))).toBe(true);
    expect(existsSync(join(home, "switchyard-turn-new"))).toBe(true);
    expect(existsSync(join(home, ".claude/projects/p/session.jsonl"))).toBe(true);
    expect(
      existsSync(
        join(home, `.codex/sessions/2026/01/01/rollout-2026-01-01T00-00-00-${oldId}.jsonl`),
      ),
    ).toBe(false);
    expect(
      existsSync(
        join(home, `.codex/sessions/2026/01/01/rollout-2026-01-01T00-00-00-${newId}.jsonl`),
      ),
    ).toBe(true);
  });
});
