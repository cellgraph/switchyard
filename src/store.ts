import { DatabaseSync } from "node:sqlite";
import type { RateLimit } from "./github.ts";

export type PullRequest = { number: number; headSha: string; draft: boolean };

export type RepositoryRecord = {
  repository: string;
  sweptAt: string | null;
  error: string | null;
  rateLimit: RateLimit | null;
};

export class Store {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS repositories (
        repository TEXT PRIMARY KEY,
        swept_at TEXT NOT NULL,
        error TEXT,
        rate_limit INTEGER,
        rate_remaining INTEGER,
        rate_reset_at TEXT
      );
      CREATE TABLE IF NOT EXISTS open_pull_requests (
        repository TEXT NOT NULL,
        number INTEGER NOT NULL,
        head_sha TEXT NOT NULL,
        draft INTEGER NOT NULL,
        PRIMARY KEY (repository, number)
      );
    `);
  }

  openPullRequests(repository: string): PullRequest[] {
    const rows = this.#db
      .prepare(
        "SELECT number, head_sha, draft FROM open_pull_requests WHERE repository = ? ORDER BY number",
      )
      .all(repository) as { number: number; head_sha: string; draft: number }[];
    return rows.map((row) => ({
      number: row.number,
      headSha: row.head_sha,
      draft: row.draft === 1,
    }));
  }

  /** Replaces a repository's open PRs with the latest listing and records the sweep. */
  recordSweep(repository: string, pullRequests: PullRequest[], rateLimit: RateLimit | null) {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      this.#db.prepare("DELETE FROM open_pull_requests WHERE repository = ?").run(repository);
      const insert = this.#db.prepare(
        "INSERT INTO open_pull_requests (repository, number, head_sha, draft) VALUES (?, ?, ?, ?)",
      );
      for (const pr of pullRequests) {
        insert.run(repository, pr.number, pr.headSha, pr.draft ? 1 : 0);
      }
      this.#db
        .prepare(
          `INSERT OR REPLACE INTO repositories
             (repository, swept_at, error, rate_limit, rate_remaining, rate_reset_at)
           VALUES (?, ?, NULL, ?, ?, ?)`,
        )
        .run(
          repository,
          new Date().toISOString(),
          rateLimit?.limit ?? null,
          rateLimit?.remaining ?? null,
          rateLimit?.resetAt ?? null,
        );
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Records a failed sweep. The last successful listing stays in place. */
  recordError(repository: string, message: string) {
    this.#db
      .prepare(
        `INSERT INTO repositories (repository, swept_at, error) VALUES (?, ?, ?)
         ON CONFLICT (repository) DO UPDATE SET swept_at = excluded.swept_at, error = excluded.error`,
      )
      .run(repository, new Date().toISOString(), message);
  }

  repository(repository: string): RepositoryRecord {
    const row = this.#db
      .prepare(
        "SELECT swept_at, error, rate_limit, rate_remaining, rate_reset_at FROM repositories WHERE repository = ?",
      )
      .get(repository) as
      | {
          swept_at: string;
          error: string | null;
          rate_limit: number | null;
          rate_remaining: number | null;
          rate_reset_at: string | null;
        }
      | undefined;
    return {
      repository,
      sweptAt: row?.swept_at ?? null,
      error: row?.error ?? null,
      rateLimit:
        row?.rate_limit != null && row.rate_remaining != null && row.rate_reset_at != null
          ? { limit: row.rate_limit, remaining: row.rate_remaining, resetAt: row.rate_reset_at }
          : null,
    };
  }
}
