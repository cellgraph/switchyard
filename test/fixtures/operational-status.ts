import { DatabaseSync } from "node:sqlite";
import { WorkflowStore } from "../../src/store.ts";

export function makeStatusFixture(path: string) {
  const repository = "fixture/switchboard";
  const pullRequest = 17;
  const workflowId = `${repository}#${pullRequest}`;
  const headSha = "a1".repeat(20);
  const revision = "b2".repeat(20);
  const store = new WorkflowStore(path);
  try {
    const plans = store.plans();
    const plan = plans.approve({
      repository,
      path: "docs/plans/001-fixture.md",
      revision,
      blobSha: revision,
      baseBranch: "main",
      increments: [
        { number: 1, title: "Foundations", scope: "Fixture" },
        { number: 2, title: "Second increment", scope: "Fixture" },
      ],
    });
    const active = plans.update(plan, (next) => {
      next.increments[0]!.merge = {
        headSha: revision,
        mergeSha: revision,
        mergedBy: 1,
        mergedAt: plan.approvedAt,
      };
    })!;
    plans.associate(active, { pullRequest, headSha, source: "operator" });

    store.createWorkflow({
      id: workflowId,
      identity: { repository, pullRequest },
      state: "awaiting_review",
      headSha,
      requiredChecks: null,
      checks: [],
      escalationReason: null,
    });
    store.transition(workflowId, { type: "github_pull_request", status: "eligible", sha: headSha });
    store.transition(workflowId, {
      type: "checks_received",
      configuredNames: ["Quality checks", "Release smoke test"],
      evidence: [{ name: "Quality checks", sha: headSha, outcome: "passed" }],
    });
    const pr = store.prWorkflows();
    const guard = { workflow: store.getWorkflow(workflowId)!, version: pr.version(workflowId) };
    const assignment = pr.reserve(
      guard,
      { role: "reviewer", previousFindingIds: [] },
      "fixture-reviewer",
      1,
    )!;
    const executionId = assignment.executionId;
    const agent = store.agentExecutions();
    agent.claim({
      id: executionId,
      assignmentId: assignment.id,
      context: { provider: "codex", workingDirectory: "/fixture" },
    });
    agent.finish(
      executionId,
      { outcome: "unknown", reason: "Connection lost during publication." },
      null,
    );

    const attention = {
      reason: "The review attempt may have published before its connection was lost.",
      action:
        "Establish the original execution outcome and obtain operator direction before replay.",
      references: [`execution:${executionId}`],
    };
    pr.pause(
      { workflow: store.getWorkflow(workflowId)!, version: pr.version(workflowId) },
      attention,
    );
    return { id: plan.id, workflowId, headSha, revision, executionId, attention };
  } finally {
    store.close();
    // A standalone fixture can be distributed to a directory with no write access.
    using raw = new DatabaseSync(path);
    raw.exec("PRAGMA journal_mode=DELETE");
  }
}
