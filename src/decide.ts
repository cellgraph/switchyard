import type { EngineerResult, Role } from "./engineers.ts";
import type { OpenPullRequest } from "./github.ts";
import type { Reason } from "./prompts.ts";

export type TurnState = "running" | "succeeded" | "failed" | "unknown";

export type Turn = {
  id: number;
  role: Role;
  reason: Reason;
  attempt: number;
  /** The PR head when the turn started, or null for a turn that starts an increment. */
  headSha: string | null;
  state: TurnState;
  deadline: string;
  outcome: EngineerResult["outcome"] | null;
};

export type Pause = "escalated" | "allowance" | "retries" | "blocked";

type Limits = {
  maxAttempts: number;
  maxReviews: number;
  maxRevisions: number;
};

export type Situation = {
  now: string;
  pr: { headSha: string; draft: boolean };
  /** The PR is its plan's current increment PR and targets the plan branch. */
  increment: boolean;
  paused: boolean;
  /** The workflow's turns since it started or was last resumed, oldest first. */
  turns: Turn[];
  /** The latest verified engineer review of the current head. */
  review: { outcome: "clean" | "findings"; turnId: number } | null;
  /** Whether any check on the current head failed, or null until it's read. */
  checksFailed: boolean | null;
  /** For each role, its engineer's environment if that has no free turn slot, or null. */
  full: Record<Role, string | null>;
  limits: Limits;
};

export type Action =
  | { kind: "wait"; why: string }
  | { kind: "interrupt"; turnId: number }
  | { kind: "dispatch"; role: Role; reason: Reason; attempt: number }
  | { kind: "read-checks" }
  | { kind: "pause"; pause: Pause }
  | { kind: "ready" }
  | { kind: "merge" };

/** A running turn's next step, which holds even if its workflow is paused or a draft. */
function running(s: {
  now: string;
  turns: Turn[];
}): Extract<Action, { kind: "wait" | "interrupt" }> | null {
  const last = s.turns.at(-1);
  if (last?.state !== "running") return null;
  return s.now >= last.deadline
    ? { kind: "interrupt", turnId: last.id }
    : { kind: "wait", why: `${last.role} running` };
}

function dispatcher(s: { full: Record<Role, string | null> }) {
  return (
    role: Role,
    reason: Reason,
    attempt: number,
  ): Extract<Action, { kind: "wait" | "dispatch" }> => {
    const full = s.full[role];
    return full !== null
      ? { kind: "wait", why: `turn slots full in ${full}` }
      : { kind: "dispatch", role, reason, attempt };
  };
}

/** The next step for one PR. Every workflow decision is made here. */
export function decide(s: Situation): Action {
  const turn = running(s);
  if (turn !== null) return turn;
  if (s.paused) return { kind: "wait", why: "paused" };
  if (s.pr.draft) return { kind: "wait", why: "draft" };

  const last = s.turns.at(-1);
  const dispatch = dispatcher(s);
  const firstAttempts = (role: Role) =>
    s.turns.filter((turn) => turn.role === role && turn.attempt === 1).length;

  if (last?.state === "succeeded" && last.outcome === "blocked")
    return { kind: "pause", pause: "blocked" };
  if (last?.state === "succeeded" && last.outcome === "escalated") {
    return { kind: "pause", pause: "escalated" };
  }
  // A failed turn on an older head isn't retried: the new head needs its own review anyway.
  if ((last?.state === "failed" || last?.state === "unknown") && last.headSha === s.pr.headSha) {
    return last.attempt >= s.limits.maxAttempts
      ? { kind: "pause", pause: "retries" }
      : dispatch(last.role, last.reason, last.attempt + 1);
  }

  // Every Implementer turn is followed by a review, even when the head didn't change, so the
  // Reviewer can close findings the Implementer answered instead of fixing.
  const lastRevision = s.turns.findLast((t) => t.role === "implementer" && t.state === "succeeded");
  if (s.review === null || s.review.turnId < (lastRevision?.id ?? 0)) {
    return firstAttempts("reviewer") >= s.limits.maxReviews
      ? { kind: "pause", pause: "allowance" }
      : dispatch("reviewer", "review", 1);
  }
  const revise = (reason: Reason): Action =>
    firstAttempts("implementer") >= s.limits.maxRevisions
      ? { kind: "pause", pause: "allowance" }
      : dispatch("implementer", reason, 1);
  if (s.review.outcome === "findings") return revise("findings");

  // Pending or absent checks don't hold a PR back: GitHub enforces the repository's rules when
  // Switchyard merges, and a refused merge is tried again on a later sweep. (ADR-0009)
  if (s.checksFailed === null) return { kind: "read-checks" };
  if (s.checksFailed) return revise("ci");
  return s.increment ? { kind: "merge" } : { kind: "ready" };
}

export type PlanSituation = {
  now: string;
  paused: boolean;
  /** The plan-branch PR is open, so the plan is waiting for the operator. */
  finished: boolean;
  /** The current increment has an open PR against the plan branch. */
  incrementPr: boolean;
  /** The current increment's turns since the plan started or was last resumed, oldest first. */
  turns: Turn[];
  /**
   * Whether the plan file on the default branch has the current increment, or null until it's
   * read. Read when an increment starts, so the operator's latest edits apply.
   */
  hasIncrement: boolean | null;
  /** For each role, its engineer's environment if that has no free turn slot, or null. */
  full: Record<Role, string | null>;
  limits: Limits;
};

export type PlanAction =
  | Extract<Action, { kind: "wait" | "interrupt" | "dispatch" | "pause" }>
  | { kind: "read-plan" }
  | { kind: "finish" };

/**
 * The next step for a run whose Implementer turn opens a PR, before a new attempt: a plan's
 * increment or an issue. Null when it's time for a new attempt. `prOpen` names an open PR that
 * the run waits for.
 */
function opening(
  s: { now: string; paused: boolean; turns: Turn[]; limits: Limits },
  prOpen: string | null,
): Extract<Action, { kind: "wait" | "interrupt" | "pause" }> | null {
  const turn = running(s);
  if (turn !== null) return turn;
  if (s.paused) return { kind: "wait", why: "paused" };
  if (prOpen !== null) return { kind: "wait", why: `${prOpen} open` };

  const last = s.turns.at(-1);
  if (last?.state === "succeeded" && last.outcome === "blocked")
    return { kind: "pause", pause: "blocked" };
  if (last?.state === "succeeded" && last.outcome === "escalated")
    return { kind: "pause", pause: "escalated" };
  // Any other earlier turn either failed or finished without opening a PR, so try again.
  if (last !== undefined && last.attempt >= s.limits.maxAttempts)
    return { kind: "pause", pause: "retries" };
  return null;
}

const nextAttempt = (turns: Turn[]) => (turns.at(-1)?.attempt ?? 0) + 1;

/**
 * The next step for one plan. An Implementer turn starts each increment by opening its PR
 * against the plan branch. The PR's own workflow takes it to a merge, which moves the plan to
 * the next increment. After the last one, the plan finishes with a PR to the default branch.
 */
export function decidePlan(s: PlanSituation): PlanAction {
  if (s.finished) return { kind: "wait", why: "plan PR open" };
  const step = opening(s, s.incrementPr ? "increment PR" : null);
  if (step !== null) return step;
  if (s.hasIncrement === null) return { kind: "read-plan" };
  if (!s.hasIncrement) return { kind: "finish" };
  return dispatcher(s)("implementer", "increment", nextAttempt(s.turns));
}

export type IssueSituation = {
  now: string;
  paused: boolean;
  /** The run's labeled PR is open. */
  pr: boolean;
  /** The run's turns since it started or was last continued, oldest first. */
  turns: Turn[];
  /** For each role, its engineer's environment if that has no free turn slot, or null. */
  full: Record<Role, string | null>;
  limits: Limits;
};

export type IssueAction = Extract<Action, { kind: "wait" | "interrupt" | "dispatch" | "pause" }>;

/**
 * The next step for an issue run until its PR is open: an Implementer turn opens a PR against
 * the default branch, retried like an increment's start. Once the PR is open, it's an ordinary
 * labeled PR, and the run only holds its opening turn to its deadline.
 */
export function decideIssue(s: IssueSituation): IssueAction {
  return (
    opening(s, s.pr ? "PR" : null) ?? dispatcher(s)("implementer", "issue", nextAttempt(s.turns))
  );
}

/** The label an operator puts on a PR to have Switchyard work on it. */
export const optInLabel = "switchyard";

/**
 * The open PRs Switchyard works on: each plan's current increment PR and plan PR, and other
 * same-repository PRs that carry the opt-in label. Other PRs, such as Dependabot's or the
 * operator's own, get no turns.
 */
export function workedOn(
  pullRequests: OpenPullRequest[],
  plans: { incrementPr: number | null; pr: { number: number } | null }[],
): OpenPullRequest[] {
  return pullRequests.filter(
    (pr) =>
      pr.sameRepository &&
      (pr.labels.includes(optInLabel) ||
        plans.some((plan) => plan.incrementPr === pr.number || plan.pr?.number === pr.number)),
  );
}
