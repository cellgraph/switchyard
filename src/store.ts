import { DatabaseSync } from "node:sqlite";
import type { RateLimit } from "./github.ts";
import type { Change, TrackedPullRequest } from "./reconcile.ts";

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
        etag TEXT,
        swept_at TEXT,
        error TEXT,
        rate_limit INTEGER,
        rate_remaining INTEGER,
        rate_reset_at TEXT
      );
      CREATE TABLE IF NOT EXISTS pull_requests (
        repository TEXT NOT NULL,
        number INTEGER NOT NULL,
        head_sha TEXT NOT NULL,
        draft INTEGER NOT NULL,
        open INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (repository, number)
      );
    `);
  }

  etag(repository: string): string | null {
    const row = this.#db
      .prepare("SELECT etag FROM repositories WHERE repository = ?")
      .get(repository) as { etag: string | null } | undefined;
    return row?.etag ?? null;
  }

  openPullRequests(repository: string): TrackedPullRequest[] {
    const rows = this.#db
      .prepare(
        "SELECT number, head_sha, draft FROM pull_requests WHERE repository = ? AND open = 1 ORDER BY number",
      )
      .all(repository) as { number: number; head_sha: string; draft: number }[];
    return rows.map((row) => ({
      number: row.number,
      headSha: row.head_sha,
      draft: row.draft === 1,
    }));
  }

  /** Records a successful sweep. With an etag, the changes and etag are applied together. */
  recordSweep(
    repository: string,
    rateLimit: RateLimit | null,
    listing?: { etag: string | null; changes: Change[] },
  ) {
    const now = new Date().toISOString();
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      for (const change of listing?.changes ?? []) {
        if (change.kind === "close") {
          this.#db
            .prepare(
              "UPDATE pull_requests SET open = 0, updated_at = ? WHERE repository = ? AND number = ?",
            )
            .run(now, repository, change.number);
        } else {
          const pr = change.pullRequest;
          this.#db
            .prepare(
              `INSERT INTO pull_requests (repository, number, head_sha, draft, open, updated_at)
               VALUES (?, ?, ?, ?, 1, ?)
               ON CONFLICT (repository, number) DO UPDATE SET
                 head_sha = excluded.head_sha, draft = excluded.draft, open = 1, updated_at = excluded.updated_at`,
            )
            .run(repository, pr.number, pr.headSha, pr.draft ? 1 : 0, now);
        }
      }
      this.#db
        .prepare(
          `INSERT INTO repositories (repository, etag, swept_at, error, rate_limit, rate_remaining, rate_reset_at)
           VALUES (?, ?, ?, NULL, ?, ?, ?)
           ON CONFLICT (repository) DO UPDATE SET
             etag = CASE WHEN ? THEN excluded.etag ELSE etag END,
             swept_at = excluded.swept_at, error = NULL,
             rate_limit = excluded.rate_limit, rate_remaining = excluded.rate_remaining,
             rate_reset_at = excluded.rate_reset_at`,
        )
        .run(
          repository,
          listing?.etag ?? null,
          now,
          rateLimit?.limit ?? null,
          rateLimit?.remaining ?? null,
          rateLimit?.resetAt ?? null,
          listing === undefined ? 0 : 1,
        );
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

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
          swept_at: string | null;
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
