import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { housekeeping } from "../src/rex.ts";

describe("housekeeping", () => {
  it("removes old turn directories, Codex sessions and turns' OpenCode sessions, keeping running turns and Claude Code's sessions", () => {
    const home = mkdtempSync(join(tmpdir(), "switchyard-home-"));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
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
    // Records the Codex calls; deleting the session is Codex's own work.
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "codex"), '#!/usr/bin/env bash\necho "$*" >> ~/codex-calls\n');
    chmodSync(join(bin, "codex"), 0o755);
    // OpenCode lists its sessions in pages, and deletes them itself.
    const session = (id: string, directory: string, updated: number) => ({
      id,
      time: { created: updated, updated },
      location: { directory: join(home, directory) },
    });
    const page = (data: unknown[], next: string | null) =>
      JSON.stringify({ data, cursor: { next } });
    writeFileSync(
      join(home, "page-1.json"),
      page([session("ses_new", "switchyard-turn-new", Date.now())], "c1"),
    );
    writeFileSync(
      join(home, "page-2.json"),
      page(
        [
          session("ses_old", "switchyard-turn-old", old.getTime()),
          session("ses_other", "project", old.getTime()),
        ],
        "c2",
      ),
    );
    writeFileSync(join(home, "page-3.json"), page([], "c3"));
    writeFileSync(
      join(bin, "opencode"),
      [
        "#!/usr/bin/env bash",
        'echo "$*" >> ~/opencode-calls',
        'case "$*" in',
        "  *cursor=c2*) cat ~/page-3.json ;;",
        "  *cursor=c1*) cat ~/page-2.json ;;",
        "  api\\ session.list*) cat ~/page-1.json ;;",
        "esac",
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "opencode"), 0o755);

    const output = execFileSync("bash", ["-c", housekeeping(60, ["switchyard-turn-running"])], {
      env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` },
      encoding: "utf8",
    });

    expect(output).toBe("1 2\n");
    expect(existsSync(join(home, "switchyard-turn-old"))).toBe(false);
    expect(existsSync(join(home, "switchyard-turn-running"))).toBe(true);
    expect(existsSync(join(home, "switchyard-turn-new"))).toBe(true);
    expect(existsSync(join(home, ".claude/projects/p/session.jsonl"))).toBe(true);
    expect(readFileSync(join(home, "codex-calls"), "utf8")).toBe(`delete --force ${oldId}\n`);
    expect(readFileSync(join(home, "opencode-calls"), "utf8")).toBe(
      [
        "api session.list --param limit=200 --standalone",
        "api session.list --param limit=200 --param cursor=c1 --standalone",
        "api session.list --param limit=200 --param cursor=c2 --standalone",
        "session delete ses_old --standalone",
        "",
      ].join("\n"),
    );
  });
});
