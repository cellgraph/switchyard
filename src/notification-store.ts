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
    retired_at TEXT,
    delivered_at TEXT,
    plan_held INTEGER NOT NULL DEFAULT 0 CHECK(plan_held IN (0, 1)),
    CHECK(retired_at IS NULL OR delivered_at IS NULL),
    UNIQUE(kind, source_id, episode)
  );
  CREATE INDEX pending_notifications ON notification_outbox(id)
    WHERE retired_at IS NULL AND delivered_at IS NULL AND plan_held=0;
`;

type Context = {
  repository: string;
  pullRequest?: number | undefined;
  headSha?: string;
  planId?: string;
  planRevision?: string;
  increment?: number | undefined;
  assignmentId?: string | undefined;
  prAssignmentId?: string | undefined;
};

type Payload = Context & Attention & { mergeSha?: string };

export function createNotificationStore(db: DatabaseSync) {
  function enqueue(kind: Kind, sourceId: string, episode: number, payload: Payload) {
    db.prepare(
      `INSERT INTO notification_outbox(kind, source_id, episode, payload, created_at)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT(kind, source_id, episode) DO NOTHING`,
    ).run(kind, sourceId, episode, JSON.stringify(payload), new Date().toISOString());
  }

  function retire(kind: Kind, sourceId: string) {
    db.prepare(
      `UPDATE notification_outbox SET retired_at=?
       WHERE kind=? AND source_id=? AND retired_at IS NULL AND delivered_at IS NULL`,
    ).run(new Date().toISOString(), kind, sourceId);
  }

  function forPullRequest(workflow: Workflow) {
    const { repository, pullRequest } = workflow.identity;
    const binding = db
      .prepare(
        `SELECT plan.id, plan.revision, plan.state, link.increment_number AS increment,
          json_extract(plan.record, '$.increments[' || (link.increment_number - 1) || '].assignments[#-1].id') AS assignmentId,
          json_type(plan.record, '$.increments[' || (link.increment_number - 1) || '].merge') AS mergeType
       FROM plan_pull_requests AS link JOIN plan_executions AS plan ON plan.id=link.plan_id
       WHERE link.repository=? COLLATE NOCASE AND link.pull_request=?`,
      )
      .get(repository, pullRequest);
    const context = { repository, pullRequest, headSha: workflow.headSha };
    return {
      context: binding
        ? {
            ...context,
            planId: String(binding.id),
            planRevision: String(binding.revision),
            increment: Number(binding.increment),
            assignmentId: binding.assignmentId === null ? undefined : String(binding.assignmentId),
          }
        : context,
      accepts: !binding || (binding.state === "running" && binding.mergeType === "null"),
    };
  }

  return {
    enqueue,
    retire,
    forPullRequest,
    suppressPlanReadiness(planId: string) {
      db.prepare(
        `UPDATE notification_outbox SET plan_held=1
         WHERE kind='pr_ready' AND retired_at IS NULL AND delivered_at IS NULL
           AND source_id IN (
             SELECT workflow.id FROM workflows AS workflow JOIN plan_pull_requests AS link
             ON workflow.repository=link.repository AND workflow.pull_request=link.pull_request
             WHERE link.plan_id=?
           )`,
      ).run(planId);
    },
    restorePlanReadiness(workflow: Workflow) {
      const { context, accepts } = forPullRequest(workflow);
      if (!("planId" in context) || !accepts) return;
      db.prepare(
        `UPDATE notification_outbox SET plan_held=0
         WHERE kind='pr_ready' AND source_id=? AND plan_held=1 AND retired_at IS NULL
           AND delivered_at IS NULL AND json_extract(payload, '$.headSha')=?`,
      ).run(workflow.id, workflow.headSha);
    },
    pending() {
      return db
        .prepare(
          `SELECT id, kind, source_id AS sourceId, episode, payload, created_at AS createdAt
         FROM notification_outbox WHERE retired_at IS NULL AND delivered_at IS NULL AND plan_held=0 ORDER BY id`,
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
         WHERE id=? AND delivered_at IS NULL AND retired_at IS NULL AND plan_held=0`,
          )
          .run(new Date().toISOString(), id).changes === 1
      );
    },
  };
}
