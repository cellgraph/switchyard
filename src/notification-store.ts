import type { DatabaseSync } from "node:sqlite";
import type { Attention } from "./pr-store.ts";
import type { Workflow } from "./workflow.ts";

type Kind = "pr_ready" | "pr_attention" | "plan_attention" | "plan_completed";

export const notificationSchema = `
  CREATE TABLE notification_outbox (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('pr_ready','pr_attention','plan_attention','plan_completed')),
    source_id TEXT NOT NULL,
    episode INTEGER NOT NULL,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL,
    delivered_at TEXT,
    UNIQUE(kind, source_id, episode)
  );
  CREATE INDEX pending_notifications ON notification_outbox(id)
    WHERE delivered_at IS NULL;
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
          kind: row.kind as Kind,
          sourceId: String(row.sourceId),
          episode: Number(row.episode),
          createdAt: String(row.createdAt),
          payload: JSON.parse(String(payload)) as Payload,
        }));
    },
    acknowledge(id: number) {
      return (
        db
          .prepare(
            `UPDATE notification_outbox SET delivered_at=?
         WHERE id=? AND delivered_at IS NULL`,
          )
          .run(new Date().toISOString(), id).changes === 1
      );
    },
  };
}
