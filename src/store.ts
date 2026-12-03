import { DatabaseSync } from "node:sqlite";
import type { AgentResult, Role } from "./agents.ts";
import type { Pause, Turn, TurnState } from "./decide.ts";
import type { Checks, OpenPullRequest, RateLimit } from "./github.ts";
import type { Reason } from "./prompts.ts";

export type RepositoryRecord = { repository: string; sweptAt: string | null; error: string | null };

export type Workflow = {
  repository: string;
  number: number;
  url: string;
  headSha: string;
  draft: boolean;
  /** The last decision, for status. */
  state: string;
  pause: Pause | null;
  pausedAt: string | null;
  notifiedAt: string | null;
  /** Turns up to this ID belong to before the last resume. */
  resumedAfter: number;
};

export type TurnRecord = Turn & {
  repository: string;
  number: number;
  session: string | null;
  block: string | null;
  error: string | null;
};

// Everything here can be rebuilt from GitHub, apart from in-flight turns, which are retried.
// A schema change starts from an empty database instead of migrating.
const schemaVersion = 2;

export class Store {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    const { user_version } = this.#db.prepare("PRAGMA user_version").get() as {
      user_version: number;
    };
    if (user_version !== schemaVersion) {
      const tables = this.#db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as { name: string }[];
      for (const { name } of tables) this.#db.exec(`DROP TABLE "${name}"`);
      this.#db.exec(`PRAGMA user_version = ${schemaVersion}`);
    }
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS repositories (
        repository TEXT PRIMARY KEY,
        swept_at TEXT NOT NULL,
        error TEXT
      );
      CREATE TABLE IF NOT EXISTS rate_limit (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        rate_limit INTEGER NOT NULL,
        remaining INTEGER NOT NULL,
        reset_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workflows (
        repository TEXT NOT NULL,
        number INTEGER NOT NULL,
        url TEXT NOT NULL,
        head_sha TEXT NOT NULL,
        draft INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'new',
        pause TEXT,
        paused_at TEXT,
        notified_at TEXT,
        resumed_after INTEGER NOT NULL,
        PRIMARY KEY (repository, number)
      );
      CREATE TABLE IF NOT EXISTS turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repository TEXT NOT NULL,
        number INTEGER NOT NULL,
        role TEXT NOT NULL,
        reason TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        head_sha TEXT NOT NULL,
        state TEXT NOT NULL,
        started_at TEXT NOT NULL,
        deadline TEXT NOT NULL,
        session TEXT,
        block TEXT,
        finished_at TEXT,
        result TEXT,
        error TEXT
      );
      CREATE TABLE IF NOT EXISTS reviews (
        repository TEXT NOT NULL,
        number INTEGER NOT NULL,
        head_sha TEXT NOT NULL,
        review_id INTEGER NOT NULL,
        outcome TEXT NOT NULL,
        turn_id INTEGER NOT NULL,
        PRIMARY KEY (repository, number, review_id)
      );
      CREATE TABLE IF NOT EXISTS checks (
        repository TEXT NOT NULL,
        head_sha TEXT NOT NULL,
        result TEXT NOT NULL,
        PRIMARY KEY (repository, head_sha)
      );
    `);
  }

  #transaction<T>(body: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = body();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * Records a repository's open same-repository PRs. Returns the workflows whose PRs are no
   * longer open, after removing them.
   */
  recordSweep(repository: string, pullRequests: OpenPullRequest[]): Workflow[] {
    return this.#transaction(() => {
      const open = new Set(pullRequests.map((pr) => pr.number));
      const ended = this.workflows(repository).filter((workflow) => !open.has(workflow.number));
      for (const workflow of ended) {
        this.#db
          .prepare("DELETE FROM workflows WHERE repository = ? AND number = ?")
          .run(repository, workflow.number);
      }
      // A reopened PR starts again, so its earlier turns don't count against it.
      const upsert = this.#db.prepare(
        `INSERT INTO workflows (repository, number, url, head_sha, draft, resumed_after)
         VALUES (?, ?, ?, ?, ?, (SELECT coalesce(max(id), 0) FROM turns))
         ON CONFLICT (repository, number) DO UPDATE SET
           url = excluded.url, head_sha = excluded.head_sha, draft = excluded.draft`,
      );
      for (const pr of pullRequests)
        upsert.run(repository, pr.number, pr.url, pr.headSha, pr.draft ? 1 : 0);
      this.#db
        .prepare(
          `INSERT OR REPLACE INTO repositories (repository, swept_at, error) VALUES (?, ?, NULL)`,
        )
        .run(repository, new Date().toISOString());
      return ended;
    });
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
      .prepare("SELECT swept_at, error FROM repositories WHERE repository = ?")
      .get(repository) as { swept_at: string; error: string | null } | undefined;
    return { repository, sweptAt: row?.swept_at ?? null, error: row?.error ?? null };
  }

  recordRateLimit(rate: RateLimit) {
    this.#db
      .prepare(
        "INSERT OR REPLACE INTO rate_limit (id, rate_limit, remaining, reset_at) VALUES (1, ?, ?, ?)",
      )
      .run(rate.limit, rate.remaining, rate.resetAt);
  }

  rateLimit(): RateLimit | null {
    const row = this.#db.prepare("SELECT rate_limit, remaining, reset_at FROM rate_limit").get() as
      { rate_limit: number; remaining: number; reset_at: string } | undefined;
    return row ? { limit: row.rate_limit, remaining: row.remaining, resetAt: row.reset_at } : null;
  }

  workflows(repository?: string): Workflow[] {
    const rows = (
      repository === undefined
        ? this.#db.prepare("SELECT * FROM workflows ORDER BY repository, number").all()
        : this.#db
            .prepare("SELECT * FROM workflows WHERE repository = ? ORDER BY number")
            .all(repository)
    ) as Record<string, string | number | null>[];
    return rows.map((row) => ({
      repository: row.repository as string,
      number: row.number as number,
      url: row.url as string,
      headSha: row.head_sha as string,
      draft: row.draft === 1,
      state: row.state as string,
      pause: row.pause as Pause | null,
      pausedAt: row.paused_at as string | null,
      notifiedAt: row.notified_at as string | null,
      resumedAfter: row.resumed_after as number,
    }));
  }

  setState(repository: string, number: number, state: string) {
    this.#db
      .prepare("UPDATE workflows SET state = ? WHERE repository = ? AND number = ?")
      .run(state, repository, number);
  }

  pause(repository: string, number: number, pause: Pause) {
    this.#db
      .prepare(
        `UPDATE workflows SET pause = ?, paused_at = ?, notified_at = NULL, state = ?
         WHERE repository = ? AND number = ?`,
      )
      .run(pause, new Date().toISOString(), `paused: ${pause}`, repository, number);
  }

  markNotified(repository: string, number: number) {
    this.#db
      .prepare("UPDATE workflows SET notified_at = ? WHERE repository = ? AND number = ?")
      .run(new Date().toISOString(), repository, number);
  }

  /** Clears a pause and starts the workflow's turn counts again. False if it isn't enrolled. */
  resume(repository: string, number: number): boolean {
    const { changes } = this.#db
      .prepare(
        `UPDATE workflows SET pause = NULL, paused_at = NULL, notified_at = NULL, state = 'resumed',
           resumed_after = (SELECT coalesce(max(id), 0) FROM turns)
         WHERE lower(repository) = lower(?) AND number = ?`,
      )
      .run(repository, number);
    return changes > 0;
  }

  startTurn(turn: {
    repository: string;
    number: number;
    role: Role;
    reason: Reason;
    attempt: number;
    headSha: string;
    deadline: string;
  }): number {
    const { lastInsertRowid } = this.#db
      .prepare(
        `INSERT INTO turns (repository, number, role, reason, attempt, head_sha, state, started_at, deadline)
         VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
      )
      .run(
        turn.repository,
        turn.number,
        turn.role,
        turn.reason,
        turn.attempt,
        turn.headSha,
        new Date().toISOString(),
        turn.deadline,
      );
    return Number(lastInsertRowid);
  }

  setTurnSession(id: number, session: string, block: string) {
    this.#db
      .prepare("UPDATE turns SET session = ?, block = ? WHERE id = ?")
      .run(session, block, id);
  }

  finishTurn(
    id: number,
    state: Exclude<TurnState, "running">,
    result: AgentResult | null,
    error: string | null,
  ) {
    this.#db
      .prepare("UPDATE turns SET state = ?, finished_at = ?, result = ?, error = ? WHERE id = ?")
      .run(
        state,
        new Date().toISOString(),
        result === null ? null : JSON.stringify(result),
        error,
        id,
      );
  }

  #turns(where: string, ...params: (string | number)[]): TurnRecord[] {
    const rows = this.#db
      .prepare(`SELECT * FROM turns WHERE ${where} ORDER BY id`)
      .all(...params) as Record<string, string | number | null>[];
    return rows.map((row) => ({
      id: row.id as number,
      repository: row.repository as string,
      number: row.number as number,
      role: row.role as Role,
      reason: row.reason as Reason,
      attempt: row.attempt as number,
      headSha: row.head_sha as string,
      state: row.state as TurnState,
      deadline: row.deadline as string,
      session: row.session as string | null,
      block: row.block as string | null,
      error: row.error as string | null,
      outcome:
        row.result === null ? null : (JSON.parse(row.result as string) as AgentResult).outcome,
    }));
  }

  /** A workflow's turns since it started or was last resumed. */
  turns(workflow: Workflow): TurnRecord[] {
    return this.#turns(
      "repository = ? AND number = ? AND id > ?",
      workflow.repository,
      workflow.number,
      workflow.resumedAfter,
    );
  }

  runningTurns(): TurnRecord[] {
    return this.#turns("state = 'running'");
  }

  recordReview(review: {
    repository: string;
    number: number;
    headSha: string;
    reviewId: number;
    outcome: "clean" | "findings";
    turnId: number;
  }) {
    this.#db
      .prepare(
        `INSERT OR REPLACE INTO reviews (repository, number, head_sha, review_id, outcome, turn_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        review.repository,
        review.number,
        review.headSha,
        review.reviewId,
        review.outcome,
        review.turnId,
      );
  }

  latestReview(repository: string, number: number, headSha: string) {
    const row = this.#db
      .prepare(
        `SELECT outcome, turn_id FROM reviews WHERE repository = ? AND number = ? AND head_sha = ?
         ORDER BY turn_id DESC LIMIT 1`,
      )
      .get(repository, number, headSha) as
      { outcome: "clean" | "findings"; turn_id: number } | undefined;
    return row ? { outcome: row.outcome, turnId: row.turn_id } : null;
  }

  /** Only finished CI is kept, so a pending head is read again on the next sweep. */
  recordChecks(repository: string, headSha: string, result: Exclude<Checks, "pending">) {
    this.#db
      .prepare("INSERT OR REPLACE INTO checks (repository, head_sha, result) VALUES (?, ?, ?)")
      .run(repository, headSha, result);
  }

  checks(repository: string, headSha: string): Exclude<Checks, "pending"> | null {
    const row = this.#db
      .prepare("SELECT result FROM checks WHERE repository = ? AND head_sha = ?")
      .get(repository, headSha) as { result: "passed" | "failed" } | undefined;
    return row?.result ?? null;
  }
}
