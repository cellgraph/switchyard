import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Runs turns on the agent VM through its Rex server. A turn is a Rex session: the controller
 * copies its directory in, runs one command in a block, copies the directory back when the
 * block has closed, and kills the session.
 */
export class Rex {
  readonly #server: string;

  constructor(server: string) {
    this.#server = server;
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

  /** Starts a turn and returns its session and block. Files land in ~/switchyard-turn-ID. */
  async start(id: number, files: Record<string, string>, command: string) {
    const directory = `switchyard-turn-${id}`;
    const local = await mkdtemp(join(tmpdir(), "switchyard-"));
    try {
      await mkdir(join(local, directory));
      for (const [name, content] of Object.entries(files)) {
        await writeFile(join(local, directory, name), content);
      }
      const session = (
        JSON.parse(await this.#rex("new", directory, "--json")) as { session_id: string }
      ).session_id;
      try {
        // rex cp needs an existing parent, so turn directories live in the agent's home.
        await this.#rex("cp", "-s", session, "-r", join(local, directory), ":");
        const created = JSON.parse(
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
        const block = created.block_ids[0];
        if (block === undefined) throw new Error("Rex created no block for the turn");
        return { session, block };
      } catch (error) {
        // The controller hasn't recorded the session yet, so nothing else would close it.
        await this.kill(session).catch(() => {});
        throw error;
      }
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
  async collect(id: number, session: string, names: string[]) {
    const directory = `switchyard-turn-${id}`;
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

  /** Kills a turn's session, and with it any block still running. */
  async kill(session: string) {
    try {
      await this.#rex("kill", session);
    } catch (error) {
      if (!notFound(error)) throw error;
    }
  }

  /** Sessions on the agent's Rex server, for the soak script. */
  async sessions(): Promise<string[]> {
    const listing = JSON.parse(await this.#rex("ls", "--json")) as {
      sessions: { label: string }[];
    };
    return listing.sessions.map((session) => session.label);
  }
}

function notFound(error: unknown) {
  const stderr = (error as { stderr?: unknown }).stderr;
  return typeof stderr === "string" && /not found|no such file/i.test(stderr);
}
