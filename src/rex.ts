import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { cliVersion, type Versions } from "./release.ts";

const run = promisify(execFile);

/**
 * Runs turns on the engineer VM through its Rex server. A turn is a Rex session: the dispatcher
 * copies its directory in, runs one command in a block, copies the directory back when the
 * block has closed, and kills the session.
 */
export class Rex {
  readonly #server: string;

  constructor(server: string) {
    this.#server = server;
  }

  /**
   * Creates a session and returns its ID. Labels are fixed because Rex limits them to 128
   * characters, and turn directories hold a repository name of up to 100.
   */
  async #new(label: string) {
    return (JSON.parse(await this.#rex("new", label, "--json")) as { session_id: string })
      .session_id;
  }

  async #rex(...args: string[]): Promise<string> {
    const { stdout } = await run(
      "rex",
      ["-S", this.#server, "--autostart=false", "--timeout", "30s", ...args],
      {
        timeout: 120_000,
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    return stdout;
  }

  /**
   * Starts a turn and returns its session and block. Files land in ~/DIRECTORY, a name from
   * turnDirectory. `created` receives the session as soon as it exists, so the caller can
   * record it before anything else can fail.
   */
  async start(
    directory: string,
    files: Record<string, string>,
    command: string,
    created: (session: string) => void,
  ) {
    const local = await mkdtemp(join(tmpdir(), "switchyard-"));
    try {
      await mkdir(join(local, directory));
      for (const [name, content] of Object.entries(files)) {
        await writeFile(join(local, directory, name), content);
      }
      const session = await this.#new("switchyard-turn");
      created(session);
      // rex cp needs an existing parent, so turn directories live in the engineer's home.
      await this.#rex("cp", "-s", session, "-r", join(local, directory), ":");
      const run = JSON.parse(
        await this.#rex(
          "run",
          "-s",
          session,
          "--focus=false",
          "--label",
          "turn",
          "--json",
          "--",
          "bash",
          "-c",
          `cd ~/${directory} && { ${command}; }`,
        ),
      ) as { block_ids: string[] };
      const block = run.block_ids[0];
      if (block === undefined) throw new Error("Rex created no block for the turn");
      return { session, block };
    } finally {
      await rm(local, { recursive: true, force: true });
    }
  }

  /** Whether the turn's block is still running. A missing session counts as ended. */
  async running(session: string, block: string): Promise<boolean> {
    try {
      const listing = JSON.parse(await this.#rex("block", "ls", "-s", session, "--json")) as {
        blocks: { block_id: string }[];
      };
      return listing.blocks.some((entry) => entry.block_id === block);
    } catch (error) {
      if (notFound(error)) return false;
      throw error;
    }
  }

  /**
   * Copies the turn's files back through its session. A file the turn didn't write is null. If
   * Rex lost the session, every file is null and the turn is retried. (ADR-0008)
   */
  async collect(directory: string, session: string, names: string[]) {
    const local = await mkdtemp(join(tmpdir(), "switchyard-"));
    try {
      try {
        await this.#rex("cp", "-s", session, "-r", `:${directory}`, local);
      } catch (error) {
        if (!notFound(error)) throw error;
      }
      const files: Record<string, string | null> = {};
      for (const name of names) {
        files[name] = await readFile(join(local, directory, name), "utf8").catch(() => null);
      }
      return files;
    } finally {
      await rm(local, { recursive: true, force: true });
    }
  }

  /**
   * Removes everything in a turn's directory except the files the dispatcher wrote or reads,
   * so the engineer's clones don't fill the disk. It runs in a session of its own, because the
   * turn's may be gone.
   */
  async clean(directory: string) {
    const session = await this.#new("switchyard-clean");
    try {
      await this.#rex(
        "run",
        "-s",
        session,
        "--focus=false",
        "--wait",
        "--",
        "bash",
        "-c",
        cleaning(directory),
      );
    } finally {
      await this.kill(session);
    }
  }

  /** Measures the free disk space in the engineer's home, in bytes. */
  async freeDisk(): Promise<number> {
    const kib = await this.#output("switchyard-disk", "df -Pk ~ | awk 'NR == 2 { print $4 }'");
    if (!/^\d+$/.test(kib)) throw new Error(`df reported ${JSON.stringify(kib)} KiB free`);
    return Number(kib) * 1024;
  }

  /**
   * The versions turns run with: the engineer's running Rex server, which keeps its version until
   * it restarts, and the provider CLIs on its path.
   */
  async versions(): Promise<Versions> {
    const server = JSON.parse(await this.#rex("whoami", "--json")) as { rex_version?: unknown };
    if (typeof server.rex_version !== "string") throw new Error("Rex reported no server version");
    const [claude = "", codex = "", opencode = ""] = (
      await this.#output(
        "switchyard-versions",
        `for cli in claude codex opencode; do echo "$($cli --version 2>&1 | head -n 1)"; done`,
      )
    ).split("\n");
    return {
      rex: server.rex_version,
      claudeCode: cliVersion(claude),
      codex: cliVersion(codex),
      opencode: cliVersion(opencode),
    };
  }

  /**
   * Removes turn directories, and Codex and OpenCode sessions, last changed more than `minutes`
   * ago, except the turn directories in `keep`.
   */
  async housekeep(minutes: number, keep: string[]) {
    const output = await this.#output("switchyard-housekeeping", housekeeping(minutes, keep));
    const match = /^(\d+) (\d+)$/.exec(output);
    if (match === null) throw new Error(`Housekeeping reported ${JSON.stringify(output)}`);
    return { directories: Number(match[1]), sessionRecords: Number(match[2]) };
  }

  /** Runs a script in a session of its own and returns what it printed, trimmed. */
  async #output(label: string, script: string): Promise<string> {
    const session = await this.#new(label);
    try {
      const run = JSON.parse(
        await this.#rex(
          "run",
          "-s",
          session,
          "--focus=false",
          "--keep-open",
          "--wait",
          "--json",
          "--",
          "bash",
          "-c",
          script,
        ),
      ) as { block_ids: string[] };
      const block = run.block_ids[0];
      if (block === undefined) throw new Error(`Rex created no block for ${label}`);
      return (await this.#rex("capture", "-s", session, "-b", block, "--trim")).trim();
    } finally {
      await this.kill(session);
    }
  }

  /** Kills a turn's session, and with it any block still running. */
  async kill(session: string) {
    try {
      await this.#rex("kill", session);
    } catch (error) {
      if (!notFound(error)) throw error;
    }
  }

  /** Sessions on the engineer's Rex server, for the soak script. */
  async sessions(): Promise<string[]> {
    const listing = JSON.parse(await this.#rex("ls", "--json")) as {
      sessions: { label: string }[];
    };
    return listing.sessions.map((session) => session.label);
  }
}

/**
 * The script housekeeping runs on the engineer VM. It prints the turn directories, and the Codex and
 * OpenCode sessions, it removed. Turns ask Claude Code and Codex not to persist sessions, but
 * other use of the CLIs on the engineer VM still writes them. Claude Code removes its own through
 * `cleanupPeriodDays`, which provisioning sets, but Codex has no retention setting. Codex indexes
 * its sessions in SQLite, so `codex delete` removes them. It deletes every rollout of a session,
 * so a session with a recent rollout, such as a revert of an old one, stays whole. Codex refuses
 * to delete a session that a fork still references. The run continues, and once the fork is gone
 * a later run deletes it. OpenCode keeps every turn's session and has no retention setting, so
 * the script deletes the sessions that started in a turn directory, through OpenCode's own
 * server, as openCodeSessions does.
 */
export function housekeeping(minutes: number, keep: string[]) {
  const skip = keep.map((name) => `! -name ${quote(name)}`).join(" ");
  return (
    `set -eo pipefail; dirs=0; sessions=0; ` +
    `while IFS= read -r -d '' d; do rm -rf "$d"; dirs=$((dirs + 1)); done < <(` +
    `find ~ -mindepth 1 -maxdepth 1 -type d -name 'switchyard-turn-*' -mmin +${minutes} ` +
    `${skip} -print0); ` +
    `c=(); for r in ~/.codex/sessions ~/.codex/archived_sessions; do [ -d "$r" ] && c+=("$r"); done; ` +
    `if ((\${#c[@]})); then seen=$(find "\${c[@]}" -type f -name 'rollout-*.jsonl' -mmin -${minutes}); ` +
    `while IFS= read -r -d '' f; do f=\${f%.jsonl}; id=\${f: -36}; [[ $seen == *"$id"* ]] && continue; ` +
    `seen+=" $id"; if codex delete --force "$id" >/dev/null 2>&1; then sessions=$((sessions + 1)); fi; ` +
    `done < <(find "\${c[@]}" -type f -name 'rollout-*.jsonl' -mmin +${minutes} -print0); ` +
    `find "\${c[@]}" -mindepth 1 -type d -empty -mmin +${minutes} -delete; fi; ` +
    `oc=$(node -e ${quote(openCodeSessions)} ${minutes}); sessions=$((sessions + oc)); ` +
    `echo "$dirs $sessions"`
  );
}

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * Deletes OpenCode sessions that started in a turn directory and last changed more than
 * `minutes` ago, and prints how many. It lists every session, archived or not, through a private
 * OpenCode server, as turns run theirs, and reads all pages before deleting so the listing
 * doesn't shift. A failed listing fails housekeeping; a failed deletion is retried next run.
 */
const openCodeSessions = `
const { execFileSync } = require("node:child_process");
const turns = require("node:os").homedir() + "/switchyard-turn-";
const cutoff = Date.now() - Number(process.argv[1]) * 60000;
const opencode = (args) => execFileSync("opencode", [...args, "--standalone"], { encoding: "utf8" });
const old = [];
let cursor = null;
do {
  const page = JSON.parse(
    opencode(["api", "session.list", "--param", "limit=200", ...(cursor ? ["--param", "cursor=" + cursor] : [])]),
  );
  for (const session of page.data) {
    if ((session.location?.directory ?? "").startsWith(turns) && session.time.updated < cutoff) old.push(session.id);
  }
  cursor = page.data.length > 0 ? page.cursor.next : null;
} while (cursor);
let removed = 0;
for (const id of old) {
  try {
    opencode(["session", "delete", id]);
    removed++;
  } catch {}
}
console.log(removed);
`;

/** The script that cleans a turn's directory, ~/DIRECTORY, on the engineer VM. */
export function cleaning(directory: string) {
  const keep = kept.map((name) => `! -name ${name}`).join(" ");
  return (
    `set -e; d=~/${directory}; [ -d "$d" ] || exit 0; ` +
    `find "$d" -mindepth 1 -maxdepth 1 ${keep} -exec rm -rf {} +`
  );
}

/** The files a turn's directory keeps after cleaning. */
const kept = ["prompt.md", "schema.json", "output", "stderr", "exit"];

/**
 * A turn's directory on the engineer VM. Its start time keeps the name unused even when turn IDs
 * start again with a rebuilt database.
 */
export function turnDirectory(turn: { repository: string; id: number; startedAt: string }) {
  const name = turn.repository.split("/")[1];
  const stamp = turn.startedAt.replace(/[-:]|\.\d+/g, "");
  return `switchyard-turn-${name}-${turn.id}-${stamp}`;
}

function notFound(error: unknown) {
  const stderr = (error as { stderr?: unknown }).stderr;
  return typeof stderr === "string" && /not found|no such file/i.test(stderr);
}
