import { type Config, choiceText } from "./config.ts";
import { localTime } from "./notify.ts";
import {
  type EngineerVersions,
  type Release,
  type Versions,
  versionDifferences,
  versionsText,
} from "./release.ts";
import type { Store } from "./store.ts";

/** The engineer VM's free disk, or why it couldn't be measured. */
export type EngineerDisk = { freeBytes: number } | { error: string };

/** The deployed release, its pins, and the versions the engineer VM runs. */
export type Deployment = {
  release: Release | null;
  pins: Versions;
  engineerVersions: EngineerVersions;
};

export function status(
  config: Config,
  store: Store,
  engineerDisk: EngineerDisk,
  { release, pins, engineerVersions }: Deployment,
) {
  const running = store.runningTurns();
  return {
    release,
    pins,
    engineerVersions,
    timeZone: config.timeZone,
    rateLimit: store.rateLimit(),
    engineerDisk,
    retentionDays: config.retentionDays,
    housekeeping: store.housekeeping(),
    repositories: config.repositories.map((name) => {
      const issues = store.issues(name);
      return {
        ...store.repository(name),
        plans: store.plans(name).map((plan) => ({
          path: plan.path,
          branch: plan.branch,
          increment: plan.increment,
          incrementPr: plan.incrementPr,
          pr: plan.pr,
          state: plan.state,
          notice: plan.notice,
          notifiedAt: plan.notifiedAt,
          /** The chosen engineers that differ from the defaults, or "". */
          engineers: choiceText(config, plan.engineers),
          commentedAt: plan.commentedAt,
          turns: store
            .planTurns(plan)
            .map(({ id, role, engineer, reason, attempt, state, outcome, summary, error }) => ({
              id,
              role,
              engineer,
              reason,
              attempt,
              state,
              outcome,
              summary,
              error,
            })),
        })),
        // A run whose PR is open shows as that PR's workflow.
        issues: issues
          .filter((issue) => issue.pr === null)
          .map((issue) => ({
            number: issue.number,
            url: issue.url,
            state: issue.state,
            notice: issue.notice,
            notifiedAt: issue.notifiedAt,
            engineers: choiceText(config, issue.engineers),
            turns: store
              .issueTurns(issue)
              .map(({ id, role, engineer, reason, attempt, state, outcome, summary, error }) => ({
                id,
                role,
                engineer,
                reason,
                attempt,
                state,
                outcome,
                summary,
                error,
              })),
          })),
        workflows: store.workflows(name).map((workflow) => ({
          number: workflow.number,
          url: workflow.url,
          headSha: workflow.headSha,
          draft: workflow.draft,
          state: workflow.state,
          notice: workflow.notice,
          notifiedAt: workflow.notifiedAt,
          commentedAt: workflow.commentedAt,
          // The issue line is gone once its run's PR is open, so the PR shows the run's engineers.
          engineers: choiceText(
            config,
            issues.find((issue) => issue.pr === workflow.number)?.engineers ?? {
              reviewer: null,
              implementer: null,
            },
          ),
          turns: store
            .turns(workflow)
            .map(
              ({
                id,
                role,
                engineer,
                reason,
                attempt,
                headSha,
                state,
                outcome,
                summary,
                error,
              }) => ({
                id,
                role,
                engineer,
                reason,
                attempt,
                headSha,
                state,
                outcome,
                summary,
                error,
              }),
            ),
          running: running
            .filter((turn) => turn.repository === name && turn.number === workflow.number)
            .map(({ id, session }) => ({ id, session })),
        })),
      };
    }),
  };
}

type TurnSummary = {
  role: string;
  engineer: string;
  state: string;
  outcome: string | null;
  error: string | null;
};

/** The turn, the engineer that ran it, and how it went. */
function turnText(turn: TurnSummary): string {
  const result = turn.outcome === null ? turn.state : `${turn.state}, ${turn.outcome}`;
  return `${turn.engineer} as ${turn.role}: ${result}${turn.error ? ` — ${turn.error}` : ""}`;
}

export function statusText(report: ReturnType<typeof status>): string {
  const lines: string[] = [];
  const at = (iso: string) => localTime(iso, report.timeZone);
  lines.push(
    report.release === null
      ? "Release: none recorded, so not deployed by scripts/deploy"
      : `Release: ${report.release.release} at ${report.release.commit.slice(0, 12)}`,
  );
  if (report.rateLimit !== null) {
    const { remaining, limit, resetAt } = report.rateLimit;
    lines.push(`GitHub API: ${remaining} of ${limit} requests left until ${at(resetAt)}`);
  }
  lines.push(
    "freeBytes" in report.engineerDisk
      ? `Engineer VM: ${(report.engineerDisk.freeBytes / 1024 ** 3).toFixed(1)} GiB free`
      : `Engineer VM: free disk unknown: ${report.engineerDisk.error}`,
  );
  if ("error" in report.engineerVersions) {
    lines.push(`Engineer VM versions unknown: ${report.engineerVersions.error}`);
  } else {
    const differences = versionDifferences(report.engineerVersions, report.pins);
    lines.push(
      `Engineer VM versions: ${versionsText(report.engineerVersions)}` +
        (differences.length === 0
          ? ""
          : ` — differ from the release's pins: ${differences.join(", ")}. Re-provision it`),
    );
  }
  const housekeeping = report.housekeeping;
  const removed =
    housekeeping?.ranAt == null
      ? "not run yet"
      : `${at(housekeeping.ranAt)} removed ${housekeeping.directories} turn directories ` +
        `and ${housekeeping.sessionRecords} Codex and OpenCode sessions`;
  lines.push(
    `Retention (${report.retentionDays} days): ${removed}` +
      (housekeeping?.error == null
        ? ""
        : ` — failed ${at(housekeeping.failedAt!)}: ${housekeeping.error}`),
  );
  for (const repo of report.repositories) {
    const swept = repo.sweptAt === null ? "never swept" : `swept ${at(repo.sweptAt)}`;
    lines.push(
      `${repo.repository}: ${swept}${repo.error === null ? "" : ` — failed: ${repo.error}`}`,
    );
    for (const plan of repo.plans) {
      const pr =
        plan.pr !== null
          ? `, #${plan.pr.number}`
          : plan.incrementPr !== null
            ? `, #${plan.incrementPr}`
            : "";
      lines.push(`  plan ${plan.path} on ${plan.branch}: ${plan.state}${pr}`);
      if (plan.engineers !== "") lines.push(`    chosen engineers: ${plan.engineers}`);
      const last = plan.turns.at(-1);
      if (last) lines.push(`    last turn: ${turnText(last)}`);
    }
    for (const issue of repo.issues) {
      lines.push(`  issue #${issue.number}: ${issue.state}`);
      if (issue.engineers !== "") lines.push(`    chosen engineers: ${issue.engineers}`);
      const last = issue.turns.at(-1);
      if (last) lines.push(`    last turn: ${turnText(last)}`);
      if (issue.notice === "blocked" && last?.summary) lines.push(`    blocked: ${last.summary}`);
    }
    if (repo.workflows.length === 0) lines.push("  no PRs to work on");
    for (const workflow of repo.workflows) {
      const turns = workflow.turns.length === 0 ? "" : `, ${workflow.turns.length} turns`;
      lines.push(
        `  #${workflow.number}${workflow.draft ? " (draft)" : ""} at ${workflow.headSha.slice(0, 7)}: ${workflow.state}${turns}`,
      );
      if (workflow.engineers !== "") lines.push(`    chosen engineers: ${workflow.engineers}`);
      const last = workflow.turns.at(-1);
      if (last) lines.push(`    last turn: ${turnText(last)}`);
    }
  }
  return lines.join("\n");
}
