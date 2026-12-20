import { DatabaseSync } from "node:sqlite";
import type { EngineerChoice } from "./config.ts";
import type { EngineerResult, Role } from "./engineers.ts";
import type { Pause, Turn, TurnState } from "./decide.ts";
import type { OpenPullRequest, RateLimit } from "./github.ts";
import type { Event } from "./notify.ts";
import type { Reason } from "./prompts.ts";

export type RepositoryRecord = { repository: string; sweptAt: string | null; error: string | null };

/** The last retention run in an environment. */
export type Housekeeping = {
  ranAt: string | null;
  directories: number;
  /** Codex and OpenCode sessions. Claude Code removes its own. */
  sessionRecords: number;
  /** The last run's failure, cleared by the next successful run. */
  error: string | null;
  failedAt: string | null;
  /** When the operator was told that free disk is low. Cleared once it isn't. */
  lowDiskNotifiedAt: string | null;
};

export type Workflow = {
  repository: string;
  number: number;
  url: string;
  headSha: string;
  /** The branch the PR targets. */
  base: string;
  draft: boolean;
  /** The last decision, for status. */
  state: string;
  /**
   * A pause, or ready once an opt-in PR is ready to merge, with its time and whether the
   * notification and the PR comment about it went out.
   */
  notice: Event | null;
  noticeAt: string | null;
  notifiedAt: string | null;
  commentedAt: string | null;
  /** Turns up to this ID belong to before the last resume. */
  resumedAfter: number;
};

export type Plan = {
  repository: string;
  branch: string;
  path: string;
  /** The plan file on the default branch, for notifications. */
  url: string;
  defaultBranch: string;
  /** When the plan started, to tell its increment PRs from an earlier run's on the same branch. */
  startedAt: string;
  /** The increment in progress, counting from 1. */
  increment: number;
  /** The open PR against the plan branch for the current increment. */
  incrementPr: number | null;
  /** The plan-branch PR to the default branch, once the last increment has merged. */
  pr: { number: number; url: string } | null;
  /** The last decision, for status. */
  state: string;
  /** A pause, or plan-ready once the plan PR is open, with its time and delivery. */
  notice: Event | null;
  noticeAt: string | null;
  notifiedAt: string | null;
  /** When the plan PR was commented on about the notice. Plan pauses have no PR to comment on. */
  commentedAt: string | null;
  /** Turns up to this ID belong to before the plan was last resumed. */
  resumedAfter: number;
  /** The engineers chosen for the plan's increment PRs and plan PR. */
  engineers: EngineerChoice;
};

/** An issue run: an Implementer turn opens a PR for the issue, which then is an ordinary labeled PR. */
export type IssueRun = {
  repository: string;
  number: number;
  url: string;
  defaultBranch: string;
  /**
   * The run's open PR against the default branch, once there is one. The run stays recorded
   * until that PR closes, so its workflow's turns are held to the issue.
   */
  pr: number | null;
  /** The last decision, for status. */
  state: string;
  /** A pause, with its time and whether the notification went out. */
  notice: Pause | null;
  noticeAt: string | null;
  notifiedAt: string | null;
  /** Turns up to this ID belong to before the run was last continued. */
  resumedAfter: number;
  /** The engineers chosen for the run and its PR. */
  engineers: EngineerChoice;
};

export type TurnRecord = Turn & {
  repository: string;
  /**
   * The PR the turn works on, the issue for a turn that starts an issue run, or null for a turn
   * that starts a plan's increment.
   */
  number: number | null;
  plan: string | null;
  increment: number | null;
  startedAt: string;
  /** The name of the configured engineer that ran the turn. */
  engineer: string;
  /**
   * The environment the turn ran in, or null for a turn that failed before it started because
   * its engineer is no longer configured.
   */
  environment: string | null;
  session: string | null;
  block: string | null;
  error: string | null;
  /** The engineer's own summary of a finished turn, such as why it's blocked. */
  summary: string | null;
};

// Everything here can be rebuilt from GitHub, apart from in-flight turns, which are retried.
// A schema change starts from an empty database instead of migrating.
const schemaVersion = 9;

export class Store {
  readonly #db: DatabaseSync;
  #transitions = 0;

  /**
   * How many turn, workflow, plan and issue-run transitions this process has committed. The
   * dispatcher compares it before and after a step to tell whether a sweep moved work forward.
   */
  get transitions() {
    return this.#transitions;
  }

  #count({ changes }: { changes: number | bigint }) {
    if (Number(changes) > 0) this.#transitions++;
    return Number(changes) > 0;
  }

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
        base TEXT NOT NULL,
        draft INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'new',
        notice TEXT,
        notice_at TEXT,
        notified_at TEXT,
        commented_at TEXT,
        resumed_after INTEGER NOT NULL,
        PRIMARY KEY (repository, number)
      );
      CREATE TABLE IF NOT EXISTS plans (
        repository TEXT NOT NULL,
        branch TEXT NOT NULL,
        path TEXT NOT NULL,
        url TEXT NOT NULL,
        default_branch TEXT NOT NULL,
        increment INTEGER NOT NULL DEFAULT 1,
        increment_pr INTEGER,
        pr INTEGER,
        pr_url TEXT,
        state TEXT NOT NULL DEFAULT 'started',
        notice TEXT,
        notice_at TEXT,
        notified_at TEXT,
        commented_at TEXT,
        resumed_after INTEGER NOT NULL,
        started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        reviewer TEXT,
        implementer TEXT,
        PRIMARY KEY (repository, branch)
      );
      CREATE TABLE IF NOT EXISTS issues (
        repository TEXT NOT NULL,
        number INTEGER NOT NULL,
        url TEXT NOT NULL,
        default_branch TEXT NOT NULL,
        pr INTEGER,
        state TEXT NOT NULL DEFAULT 'started',
        notice TEXT,
        notice_at TEXT,
        notified_at TEXT,
        resumed_after INTEGER NOT NULL,
        reviewer TEXT,
        implementer TEXT,
        PRIMARY KEY (repository, number)
      );
      CREATE TABLE IF NOT EXISTS turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repository TEXT NOT NULL,
        number INTEGER,
        plan TEXT,
        increment INTEGER,
        role TEXT NOT NULL,
        engineer TEXT NOT NULL,
        environment TEXT,
        reason TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        head_sha TEXT,
        state TEXT NOT NULL,
        started_at TEXT NOT NULL,
        deadline TEXT NOT NULL,
        session TEXT,
        block TEXT,
        finished_at TEXT,
        result TEXT,
        error TEXT
      );
      CREATE TABLE IF NOT EXISTS housekeeping (
        environment TEXT PRIMARY KEY,
        ran_at TEXT,
        directories INTEGER NOT NULL DEFAULT 0,
        session_records INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        failed_at TEXT,
        low_disk_notified_at TEXT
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
   * Records the open PRs Switchyard works on in a repository. Returns the workflows whose PRs
   * aren't among them any more, after removing them.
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
        `INSERT INTO workflows (repository, number, url, head_sha, base, draft, resumed_after)
         VALUES (?, ?, ?, ?, ?, ?, (SELECT coalesce(max(id), 0) FROM turns))
         ON CONFLICT (repository, number) DO UPDATE SET
           url = excluded.url, head_sha = excluded.head_sha, base = excluded.base,
           draft = excluded.draft`,
      );
      for (const pr of pullRequests)
        upsert.run(repository, pr.number, pr.url, pr.headSha, pr.base, pr.draft ? 1 : 0);
      this.#db
        .prepare(
          `INSERT OR REPLACE INTO repositories (repository, swept_at, error) VALUES (?, ?, NULL)`,
        )
        .run(repository, new Date().toISOString());
      if (ended.length > 0) this.#transitions++;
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

  housekeeping(environment: string): Housekeeping | null {
    const row = this.#db
      .prepare("SELECT * FROM housekeeping WHERE environment = ?")
      .get(environment) as Record<string, string | number | null> | undefined;
    if (row === undefined) return null;
    return {
      ranAt: row.ran_at as string | null,
      directories: row.directories as number,
      sessionRecords: row.session_records as number,
      error: row.error as string | null,
      failedAt: row.failed_at as string | null,
      lowDiskNotifiedAt: row.low_disk_notified_at as string | null,
    };
  }

  recordHousekeeping(environment: string, run: { directories: number; sessionRecords: number }) {
    this.#db
      .prepare(
        `INSERT INTO housekeeping (environment, ran_at, directories, session_records)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (environment) DO UPDATE SET ran_at = excluded.ran_at,
           directories = excluded.directories, session_records = excluded.session_records,
           error = NULL, failed_at = NULL`,
      )
      .run(environment, new Date().toISOString(), run.directories, run.sessionRecords);
  }

  recordHousekeepingError(environment: string, message: string) {
    this.#db
      .prepare(
        `INSERT INTO housekeeping (environment, error, failed_at) VALUES (?, ?, ?)
         ON CONFLICT (environment) DO UPDATE SET error = excluded.error,
           failed_at = excluded.failed_at`,
      )
      .run(environment, message, new Date().toISOString());
  }

  /**
   * Records when the operator was told that an environment's free disk is low, or null once it
   * isn't.
   */
  markLowDiskNotified(environment: string, at: string | null) {
    this.#db
      .prepare(
        `INSERT INTO housekeeping (environment, low_disk_notified_at) VALUES (?, ?)
         ON CONFLICT (environment) DO UPDATE SET
           low_disk_notified_at = excluded.low_disk_notified_at`,
      )
      .run(environment, at);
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
      base: row.base as string,
      draft: row.draft === 1,
      state: row.state as string,
      notice: row.notice as Event | null,
      noticeAt: row.notice_at as string | null,
      notifiedAt: row.notified_at as string | null,
      commentedAt: row.commented_at as string | null,
      resumedAfter: row.resumed_after as number,
    }));
  }

  setState(repository: string, number: number, state: string) {
    this.#count(
      this.#db
        .prepare(
          "UPDATE workflows SET state = ?1 WHERE repository = ?2 AND number = ?3 AND state IS NOT ?1",
        )
        .run(state, repository, number),
    );
  }

  pause(repository: string, number: number, pause: Pause) {
    this.#count(
      this.#db
        .prepare(
          `UPDATE workflows SET notice = ?, notice_at = ?, notified_at = NULL, commented_at = NULL,
           state = ?
         WHERE repository = ? AND number = ?`,
        )
        .run(pause, new Date().toISOString(), `paused: ${pause}`, repository, number),
    );
  }

  /**
   * Records an opt-in PR as ready to merge. A PR that's still ready keeps its notice, so each
   * time it becomes ready is one event.
   */
  markReady(repository: string, number: number) {
    this.#db
      .prepare(
        `UPDATE workflows SET notice = 'ready', notice_at = ?, notified_at = NULL,
           commented_at = NULL
         WHERE repository = ? AND number = ? AND notice IS NULL`,
      )
      .run(new Date().toISOString(), repository, number);
  }

  /** Forgets that a PR was ready, once it no longer is. */
  clearReady(repository: string, number: number) {
    this.#db
      .prepare(
        `UPDATE workflows SET notice = NULL, notice_at = NULL, notified_at = NULL,
           commented_at = NULL
         WHERE repository = ? AND number = ? AND notice = 'ready'`,
      )
      .run(repository, number);
  }

  markNotified(repository: string, number: number) {
    this.#db
      .prepare("UPDATE workflows SET notified_at = ? WHERE repository = ? AND number = ?")
      .run(new Date().toISOString(), repository, number);
  }

  markCommented(repository: string, number: number) {
    this.#db
      .prepare("UPDATE workflows SET commented_at = ? WHERE repository = ? AND number = ?")
      .run(new Date().toISOString(), repository, number);
  }

  /**
   * Clears a pause and starts the workflow's turn counts again. False if it isn't enrolled. A
   * ready PR stays ready, so resuming it doesn't announce it again.
   */
  resume(repository: string, number: number): boolean {
    const { changes } = this.#db
      .prepare(
        `UPDATE workflows SET state = 'resumed',
           resumed_after = (SELECT coalesce(max(id), 0) FROM turns),
           notice = CASE WHEN notice = 'ready' THEN notice END,
           notice_at = CASE WHEN notice = 'ready' THEN notice_at END,
           notified_at = CASE WHEN notice = 'ready' THEN notified_at END,
           commented_at = CASE WHEN notice = 'ready' THEN commented_at END
         WHERE lower(repository) = lower(?) AND number = ?`,
      )
      .run(repository, number);
    return changes > 0;
  }

  /** Records a plan as started on its new branch. False if the plan is already running. */
  startPlan(plan: {
    repository: string;
    branch: string;
    path: string;
    url: string;
    defaultBranch: string;
    engineers: EngineerChoice;
  }): boolean {
    const { changes } = this.#db
      .prepare(
        `INSERT INTO plans (repository, branch, path, url, default_branch, reviewer, implementer,
           resumed_after)
         VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT coalesce(max(id), 0) FROM turns))
         ON CONFLICT (repository, branch) DO NOTHING`,
      )
      .run(
        plan.repository,
        plan.branch,
        plan.path,
        plan.url,
        plan.defaultBranch,
        plan.engineers.reviewer,
        plan.engineers.implementer,
      );
    return changes > 0;
  }

  /**
   * Changes the engineers chosen for a plan's later turns. A role chosen as null keeps its earlier
   * choice. False if there's no such plan.
   */
  chooseEngineersForPlan(repository: string, branch: string, choice: EngineerChoice): boolean {
    const { changes } = this.#db
      .prepare(
        `UPDATE plans SET reviewer = coalesce(?, reviewer), implementer = coalesce(?, implementer)
         WHERE repository = ? AND branch = ?`,
      )
      .run(choice.reviewer, choice.implementer, repository, branch);
    return changes > 0;
  }

  plans(repository?: string): Plan[] {
    const rows = (
      repository === undefined
        ? this.#db.prepare("SELECT * FROM plans ORDER BY repository, branch").all()
        : this.#db
            .prepare("SELECT * FROM plans WHERE repository = ? ORDER BY branch")
            .all(repository)
    ) as Record<string, string | number | null>[];
    return rows.map((row) => ({
      repository: row.repository as string,
      branch: row.branch as string,
      path: row.path as string,
      url: row.url as string,
      defaultBranch: row.default_branch as string,
      startedAt: row.started_at as string,
      increment: row.increment as number,
      incrementPr: row.increment_pr as number | null,
      pr: row.pr === null ? null : { number: row.pr as number, url: row.pr_url as string },
      state: row.state as string,
      notice: row.notice as Event | null,
      noticeAt: row.notice_at as string | null,
      notifiedAt: row.notified_at as string | null,
      commentedAt: row.commented_at as string | null,
      resumedAfter: row.resumed_after as number,
      engineers: {
        reviewer: row.reviewer as string | null,
        implementer: row.implementer as string | null,
      },
    }));
  }

  setPlanState(plan: Plan, state: string) {
    this.#count(
      this.#db
        .prepare(
          "UPDATE plans SET state = ?1 WHERE repository = ?2 AND branch = ?3 AND state IS NOT ?1",
        )
        .run(state, plan.repository, plan.branch),
    );
  }

  setIncrementPr(plan: Plan, number: number | null) {
    this.#count(
      this.#db
        .prepare("UPDATE plans SET increment_pr = ? WHERE repository = ? AND branch = ?")
        .run(number, plan.repository, plan.branch),
    );
  }

  /** Moves a plan past an increment that merged. Repeating it for the same increment is harmless. */
  advancePlan(plan: { repository: string; branch: string }, merged: number) {
    this.#count(
      this.#db
        .prepare(
          `UPDATE plans SET increment = increment + 1, increment_pr = NULL
         WHERE repository = ? AND branch = ? AND increment = ?`,
        )
        .run(plan.repository, plan.branch, merged),
    );
  }

  /** Records the plan-branch PR and queues the plan-ready notification. */
  finishPlan(plan: Plan, pr: { number: number; url: string }) {
    this.#count(
      this.#db
        .prepare(
          `UPDATE plans SET pr = ?, pr_url = ?, notice = 'plan-ready', notice_at = ?,
           notified_at = NULL, commented_at = NULL, state = 'ready for review'
         WHERE repository = ? AND branch = ?`,
        )
        .run(pr.number, pr.url, new Date().toISOString(), plan.repository, plan.branch),
    );
  }

  pausePlan(plan: Plan, pause: Pause) {
    this.#count(
      this.#db
        .prepare(
          `UPDATE plans SET notice = ?, notice_at = ?, notified_at = NULL, commented_at = NULL,
           state = ?
         WHERE repository = ? AND branch = ?`,
        )
        .run(pause, new Date().toISOString(), `paused: ${pause}`, plan.repository, plan.branch),
    );
  }

  markPlanNotified(plan: Plan) {
    this.#db
      .prepare("UPDATE plans SET notified_at = ? WHERE repository = ? AND branch = ?")
      .run(new Date().toISOString(), plan.repository, plan.branch);
  }

  markPlanCommented(plan: Plan) {
    this.#db
      .prepare("UPDATE plans SET commented_at = ? WHERE repository = ? AND branch = ?")
      .run(new Date().toISOString(), plan.repository, plan.branch);
  }

  /** Clears a plan's pause and starts its retry count again. False if no such plan is paused. */
  resumePlan(repository: string, path: string): boolean {
    const { changes } = this.#db
      .prepare(
        `UPDATE plans SET notice = NULL, notice_at = NULL, notified_at = NULL, commented_at = NULL,
           state = 'resumed',
           resumed_after = (SELECT coalesce(max(id), 0) FROM turns)
         WHERE lower(repository) = lower(?) AND path = ? AND pr IS NULL`,
      )
      .run(repository, path);
    return changes > 0;
  }

  /** Forgets a plan. Settling stops its running turn. False if there was no such plan. */
  endPlan(repository: string, branch: string): boolean {
    return this.#count(
      this.#db
        .prepare("DELETE FROM plans WHERE lower(repository) = lower(?) AND branch = ?")
        .run(repository, branch),
    );
  }

  /** Records an issue run as started. False if the issue already has a run. */
  startIssue(issue: {
    repository: string;
    number: number;
    url: string;
    defaultBranch: string;
    engineers: EngineerChoice;
  }) {
    const { changes } = this.#db
      .prepare(
        `INSERT INTO issues (repository, number, url, default_branch, reviewer, implementer,
           resumed_after)
         VALUES (?, ?, ?, ?, ?, ?, (SELECT coalesce(max(id), 0) FROM turns))
         ON CONFLICT (repository, number) DO NOTHING`,
      )
      .run(
        issue.repository,
        issue.number,
        issue.url,
        issue.defaultBranch,
        issue.engineers.reviewer,
        issue.engineers.implementer,
      );
    return changes > 0;
  }

  /**
   * Changes the engineers chosen for an issue run's later turns. A role chosen as null keeps its
   * earlier choice. False if there's no such run.
   */
  chooseEngineersForIssue(repository: string, number: number, choice: EngineerChoice): boolean {
    const { changes } = this.#db
      .prepare(
        `UPDATE issues SET reviewer = coalesce(?, reviewer), implementer = coalesce(?, implementer)
         WHERE repository = ? AND number = ?`,
      )
      .run(choice.reviewer, choice.implementer, repository, number);
    return changes > 0;
  }

  issues(repository?: string): IssueRun[] {
    const rows = (
      repository === undefined
        ? this.#db.prepare("SELECT * FROM issues ORDER BY repository, number").all()
        : this.#db
            .prepare("SELECT * FROM issues WHERE repository = ? ORDER BY number")
            .all(repository)
    ) as Record<string, string | number | null>[];
    return rows.map((row) => ({
      repository: row.repository as string,
      number: row.number as number,
      url: row.url as string,
      defaultBranch: row.default_branch as string,
      pr: row.pr as number | null,
      state: row.state as string,
      notice: row.notice as Pause | null,
      noticeAt: row.notice_at as string | null,
      notifiedAt: row.notified_at as string | null,
      resumedAfter: row.resumed_after as number,
      engineers: {
        reviewer: row.reviewer as string | null,
        implementer: row.implementer as string | null,
      },
    }));
  }

  setIssueState(issue: IssueRun, state: string) {
    this.#count(
      this.#db
        .prepare(
          "UPDATE issues SET state = ?1 WHERE repository = ?2 AND number = ?3 AND state IS NOT ?1",
        )
        .run(state, issue.repository, issue.number),
    );
  }

  setIssuePr(issue: IssueRun, pr: number) {
    this.#count(
      this.#db
        .prepare(`UPDATE issues SET pr = ?, state = 'PR open' WHERE repository = ? AND number = ?`)
        .run(pr, issue.repository, issue.number),
    );
  }

  pauseIssue(issue: IssueRun, pause: Pause) {
    this.#count(
      this.#db
        .prepare(
          `UPDATE issues SET notice = ?, notice_at = ?, notified_at = NULL, state = ?
         WHERE repository = ? AND number = ?`,
        )
        .run(pause, new Date().toISOString(), `paused: ${pause}`, issue.repository, issue.number),
    );
  }

  markIssueNotified(issue: IssueRun) {
    this.#db
      .prepare("UPDATE issues SET notified_at = ? WHERE repository = ? AND number = ?")
      .run(new Date().toISOString(), issue.repository, issue.number);
  }

  /** Clears an issue run's pause and starts its retry count again. False if it isn't paused. */
  resumeIssue(repository: string, number: number): boolean {
    const { changes } = this.#db
      .prepare(
        `UPDATE issues SET notice = NULL, notice_at = NULL, notified_at = NULL,
           state = 'resumed', resumed_after = (SELECT coalesce(max(id), 0) FROM turns)
         WHERE repository = ? AND number = ? AND notice IS NOT NULL AND pr IS NULL`,
      )
      .run(repository, number);
    return changes > 0;
  }

  /** Forgets an issue run. Settling stops its running turn. */
  endIssue(issue: { repository: string; number: number }) {
    this.#count(
      this.#db
        .prepare("DELETE FROM issues WHERE repository = ? AND number = ?")
        .run(issue.repository, issue.number),
    );
  }

  startTurn(turn: {
    repository: string;
    number: number | null;
    plan: string | null;
    increment: number | null;
    role: Role;
    engineer: string;
    environment: string | null;
    reason: Reason;
    attempt: number;
    headSha: string | null;
    startedAt: string;
    deadline: string;
  }): number {
    const inserted = this.#db
      .prepare(
        `INSERT INTO turns (repository, number, plan, increment, role, engineer, environment,
           reason, attempt, head_sha, state, started_at, deadline)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
      )
      .run(
        turn.repository,
        turn.number,
        turn.plan,
        turn.increment,
        turn.role,
        turn.engineer,
        turn.environment,
        turn.reason,
        turn.attempt,
        turn.headSha,
        turn.startedAt,
        turn.deadline,
      );
    this.#count(inserted);
    return Number(inserted.lastInsertRowid);
  }

  setTurnSession(id: number, session: string, block: string | null) {
    this.#db
      .prepare("UPDATE turns SET session = ?, block = ? WHERE id = ?")
      .run(session, block, id);
  }

  finishTurn(
    id: number,
    state: Exclude<TurnState, "running">,
    result: EngineerResult | null,
    error: string | null,
  ) {
    this.#count(
      this.#db
        .prepare("UPDATE turns SET state = ?, finished_at = ?, result = ?, error = ? WHERE id = ?")
        .run(
          state,
          new Date().toISOString(),
          result === null ? null : JSON.stringify(result),
          error,
          id,
        ),
    );
  }

  #turns(where: string, ...params: (string | number)[]): TurnRecord[] {
    const rows = this.#db
      .prepare(`SELECT * FROM turns WHERE ${where} ORDER BY id`)
      .all(...params) as Record<string, string | number | null>[];
    return rows.map((row) => {
      const result =
        row.result === null ? null : (JSON.parse(row.result as string) as EngineerResult);
      return {
        id: row.id as number,
        repository: row.repository as string,
        number: row.number as number | null,
        plan: row.plan as string | null,
        increment: row.increment as number | null,
        startedAt: row.started_at as string,
        role: row.role as Role,
        engineer: row.engineer as string,
        environment: row.environment as string | null,
        reason: row.reason as Reason,
        attempt: row.attempt as number,
        headSha: row.head_sha as string | null,
        state: row.state as TurnState,
        deadline: row.deadline as string,
        session: row.session as string | null,
        block: row.block as string | null,
        error: row.error as string | null,
        outcome: result?.outcome ?? null,
        summary: result?.summary ?? null,
      };
    });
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

  /** The current increment's turns since the plan started or was last resumed. */
  planTurns(plan: Plan): TurnRecord[] {
    return this.#turns(
      "repository = ? AND plan = ? AND increment = ? AND id > ?",
      plan.repository,
      plan.branch,
      plan.increment,
      plan.resumedAfter,
    );
  }

  /** An issue run's turns since it started or was last continued. */
  issueTurns(issue: IssueRun): TurnRecord[] {
    return this.#turns(
      "repository = ? AND number = ? AND reason = 'issue' AND id > ?",
      issue.repository,
      issue.number,
      issue.resumedAfter,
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
}
