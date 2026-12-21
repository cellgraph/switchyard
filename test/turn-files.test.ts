import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Engineer } from "../src/config.ts";
import { turnCommand } from "../src/engineers.ts";
import { cleaning } from "../src/rex.ts";

const engineers: Engineer[] = [
  { provider: "claude", model: "haiku" },
  { provider: "codex", model: "gpt-6-luna" },
  { provider: "opencode", model: "opencode/big-pickle" },
];

/**
 * Runs a turn as Rex does, in ~/DIRECTORY, with a provider CLI that makes a temporary directory
 * with `mktemp -d` and then exits with `ending` or keeps running until it's killed, as a timed-out
 * turn is. Then it cleans the directory as the dispatcher does when the turn ends.
 */
async function turn(engineer: Engineer, ending: "succeeds" | "fails" | "times out") {
  const home = mkdtempSync(join(tmpdir(), "switchyard-turn-files-"));
  try {
    const directory = "switchyard-turn-repo-1-20260101T000000Z";
    mkdirSync(join(home, directory));
    writeFileSync(join(home, directory, "prompt.md"), "Work.");
    writeFileSync(join(home, directory, "schema.json"), "{}");
    const bin = join(home, "bin");
    mkdirSync(bin);
    const end = { succeeds: "exit 0", fails: "exit 1", "times out": "exec sleep 60" }[ending];
    writeFileSync(
      join(bin, engineer.provider),
      `#!/usr/bin/env bash\nd=$(mktemp -d)\ntouch "$d/file"\necho "$d" > ~/made\n${end}\n`,
    );
    chmodSync(join(bin, engineer.provider), 0o755);
    const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` };
    const child = spawn("bash", ["-c", `cd ~/${directory} && { ${turnCommand(engineer)}; }`], {
      env,
      detached: true,
      stdio: "ignore",
    });
    const closed = new Promise((resolve) => child.on("close", resolve));
    if (ending === "times out") {
      while (!existsSync(join(home, "made"))) await new Promise((r) => setTimeout(r, 20));
      process.kill(-child.pid!, "SIGKILL");
    }
    await closed;
    const made = readFileSync(join(home, "made"), "utf8").trim();
    const before = existsSync(join(made, "file"));
    execFileSync("bash", ["-c", cleaning(directory)], { env });
    return {
      made,
      before,
      after: existsSync(made),
      left: readdirSync(join(home, directory)).sort(),
      turnTmp: join(home, directory, "tmp"),
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe("a turn's temporary files", () => {
  it.each(
    engineers.flatMap((engineer) =>
      (["succeeds", "fails", "times out"] as const).map((ending) => [engineer, ending] as const),
    ),
  )("are removed when a %j turn %s", async (engineer, ending) => {
    const result = await turn(engineer, ending);
    expect(result.made.startsWith(`${result.turnTmp}/`)).toBe(true);
    expect(result.before).toBe(true);
    expect(result.after).toBe(false);
    expect(result.left).toEqual(
      ending === "times out"
        ? ["output", "prompt.md", "schema.json", "stderr"]
        : ["exit", "output", "prompt.md", "schema.json", "stderr"],
    );
  });
});
