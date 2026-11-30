import type { DatabaseSync } from "node:sqlite";
import type { Attention } from "./pr-store.ts";
import type { Workflow } from "./workflow.ts";

type Kind = "pr_ready" | "pr_attention" | "plan_attention" | "plan_completed";
export type DeliveryFailure =
  | "malformed_event"
  | "timeout"
  | "transport"
  | "server"
  | "throttled"
  | "rejected"
  | "invalid_response";

export const notificationSchema = `
  CREATE TABLE notification_outbox (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('pr_ready','pr_attention','plan_attention','plan_completed','controller_health')),
    source_id TEXT NOT NULL,
    episode INTEGER NOT NULL,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL,
    delivered_at TEXT,
    message_id INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    retry_at INTEGER,
    failure TEXT,
    failed_at TEXT,
    UNIQUE(kind, source_id, episode)
  );
  CREATE INDEX pending_notifications ON notification_outbox(id)
    WHERE delivered_at IS NULL AND failed_at IS NULL;
  CREATE TABLE notification_sender (slot INTEGER PRIMARY KEY CHECK(slot=1), progress_at TEXT NOT NULL);
`;

type Context = {
  repository: string;
  pullRequest?: number | undefined;
  headSha?: string | undefined;
  planId?: string;
  planRevision?: string;
  increment?: number | undefined;
  assignmentId?: string | undefined;
  prAssignmentId?: string | undefined;
};

type Payload = Context & Attention & { mergeSha?: string };

export function createNotificationStore(db: DatabaseSync) {
  function enqueue(kind: Kind, sourceId: string, episode: number, payload: Payload, at: string) {
    db.prepare(
      `INSERT INTO notification_outbox(kind, source_id, episode, payload, created_at)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT(kind, source_id, episode) DO NOTHING`,
    ).run(kind, sourceId, episode, JSON.stringify(payload), at);
  }

  function forPullRequest(workflow: Workflow) {
    const { repository, pullRequest } = workflow.identity;
    const binding = db
      .prepare(
        `SELECT plan.id, plan.revision, link.increment_number AS increment,
          json_extract(plan.record, '$.increments[' || (link.increment_number - 1) || '].assignments[#-1].id') AS assignmentId
       FROM plan_pull_requests AS link JOIN plan_executions AS plan ON plan.id=link.plan_id
       WHERE link.repository=? COLLATE NOCASE AND link.pull_request=?`,
      )
      .get(repository, pullRequest);
    const context = { repository, pullRequest, headSha: workflow.headSha };
    return binding
      ? {
          ...context,
          planId: String(binding.id),
          planRevision: String(binding.revision),
          increment: Number(binding.increment),
          assignmentId: binding.assignmentId === null ? undefined : String(binding.assignmentId),
        }
      : context;
  }

  return {
    enqueue,
    health(condition: "stale_progress" | "full_sweep_unavailable", onset: number, at: string) {
      db.prepare(
        `INSERT INTO notification_outbox(kind, source_id, episode, payload, created_at)
         VALUES ('controller_health', ?, ?, ?, ?) ON CONFLICT(kind, source_id, episode) DO NOTHING`,
      ).run(condition, onset, JSON.stringify({ condition }), at);
    },
    next(now: number) {
      const row = db
        .prepare(
          `SELECT id, kind, payload, created_at AS createdAt, attempts
         FROM notification_outbox WHERE delivered_at IS NULL AND failed_at IS NULL
         AND (retry_at IS NULL OR retry_at <= ?)
         AND NOT EXISTS (SELECT 1 FROM notification_outbox
           WHERE failure='throttled' AND delivered_at IS NULL AND failed_at IS NULL AND retry_at > ?)
         ORDER BY id LIMIT 1`,
        )
        .get(now, now);
      return row as
        | { id: number; kind: string; payload: string; createdAt: string; attempts: number }
        | undefined;
    },
    beginAttempt(id: number) {
      db.prepare(
        "UPDATE notification_outbox SET attempts=attempts+1 WHERE id=? AND delivered_at IS NULL AND failed_at IS NULL",
      ).run(id);
    },
    delivered(id: number, messageId: number, at: string) {
      return (
        db
          .prepare(
            `UPDATE notification_outbox SET delivered_at=?, message_id=?, retry_at=NULL, failure=NULL
         WHERE id=? AND delivered_at IS NULL AND failed_at IS NULL`,
          )
          .run(at, messageId, id).changes === 1
      );
    },
    fail(id: number, failure: DeliveryFailure, retryAt: number | null, at: string) {
      return (
        db
          .prepare(
            `UPDATE notification_outbox SET failure=?, retry_at=?, failed_at=?
         WHERE id=? AND delivered_at IS NULL AND failed_at IS NULL`,
          )
          .run(failure, retryAt, retryAt === null ? at : null, id).changes === 1
      );
    },
    requeue(id: number) {
      return (
        db
          .prepare(
            `UPDATE notification_outbox SET failed_at=NULL, retry_at=NULL
         WHERE id=? AND delivered_at IS NULL AND failed_at IS NOT NULL`,
          )
          .run(id).changes === 1
      );
    },
    senderProgress(at: string) {
      db.prepare("INSERT OR REPLACE INTO notification_sender VALUES (1, ?)").run(at);
    },
    deliveryStatus() {
      return {
        senderProgressAt:
          db.prepare("SELECT progress_at FROM notification_sender").get()?.progress_at ?? null,
        backlog: {
          pending: db
            .prepare(
              `SELECT count(*) AS pending
            FROM notification_outbox WHERE delivered_at IS NULL AND failed_at IS NULL`,
            )
            .get()?.pending,
          oldestPending:
            db
              .prepare(
                `SELECT id, created_at AS observedAt, attempts, retry_at AS retryAt
            FROM notification_outbox WHERE delivered_at IS NULL AND failed_at IS NULL
            ORDER BY created_at, id LIMIT 1`,
              )
              .get() ?? null,
        },
        failed: db
          .prepare(`SELECT count(*) AS count FROM notification_outbox WHERE failed_at IS NOT NULL`)
          .get()?.count,
        lastDelivery:
          db
            .prepare(
              `SELECT id, delivered_at AS deliveredAt, message_id AS messageId
          FROM notification_outbox WHERE delivered_at IS NOT NULL ORDER BY delivered_at DESC, id DESC LIMIT 1`,
            )
            .get() ?? null,
        failures: db
          .prepare(
            `SELECT id, attempts, failure, retry_at AS retryAt, failed_at AS failedAt
          FROM notification_outbox WHERE delivered_at IS NULL AND failure IS NOT NULL ORDER BY id`,
          )
          .all(),
      };
    },
    forPullRequest,
    pending() {
      return db
        .prepare(
          `SELECT id, kind, source_id AS sourceId, episode, payload, created_at AS createdAt
         FROM notification_outbox WHERE delivered_at IS NULL ORDER BY id`,
        )
        .all()
        .map(({ payload, ...row }) => ({
          ...row,
          id: Number(row.id),
          kind: row.kind as Kind | "controller_health",
          sourceId: String(row.sourceId),
          episode: Number(row.episode),
          createdAt: String(row.createdAt),
          payload: JSON.parse(String(payload)) as Payload,
        }));
    },
  };
}
