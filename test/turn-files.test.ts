import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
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
 * with `mktemp -d` and then exits with `status`. Then it cleans the directory as the dispatcher
 * does when the turn ends or is stopped.
 */
function turn(engineer: Engineer, status: number) {
  using home = mkdtempDisposableSync(join(tmpdir(), "switchyard-turn-files-"));
  const directory = "switchyard-turn-repo-1-20260101T000000Z";
  mkdirSync(join(home.path, directory));
  writeFileSync(join(home.path, directory, "prompt.md"), "Work.");
  writeFileSync(join(home.path, directory, "schema.json"), "{}");
  const bin = join(home.path, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, engineer.provider),
    `#!/usr/bin/env bash\nd=$(mktemp -d)\ntouch "$d/file"\necho "$d" > ~/made\nexit ${status}\n`,
  );
  chmodSync(join(bin, engineer.provider), 0o755);
  const env = { ...process.env, HOME: home.path, PATH: `${bin}:${process.env.PATH}` };
  execFileSync("bash", ["-c", `cd ~/${directory} && { ${turnCommand(engineer)}; }`], { env });
  const made = readFileSync(join(home.path, "made"), "utf8").trim();
  const before = existsSync(join(made, "file"));
  execFileSync("bash", ["-c", cleaning(directory)], { env });
  return {
    made,
    before,
    after: existsSync(made),
    left: readdirSync(join(home.path, directory)).sort(),
    turnTmp: join(home.path, directory, "tmp"),
  };
}

describe("a turn's temporary files", () => {
  it.each(engineers.flatMap((engineer) => [0, 1].map((status) => [engineer, status] as const)))(
    "are removed when a %j turn exits with %i",
    (engineer, status) => {
      const result = turn(engineer, status);
      expect(result.made.startsWith(`${result.turnTmp}/`)).toBe(true);
      expect(result.before).toBe(true);
      expect(result.after).toBe(false);
      expect(result.left).toEqual(["exit", "output", "prompt.md", "schema.json", "stderr"]);
    },
  );
});
