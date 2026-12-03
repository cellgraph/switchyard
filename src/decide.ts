import type { AgentResult, Role } from "./agents.ts";
import type { Checks, RateLimit } from "./github.ts";
import type { Reason } from "./prompts.ts";

export type TurnState = "running" | "succeeded" | "failed" | "unknown";

export type Turn = {
  id: number;
  role: Role;
  reason: Reason;
  attempt: number;
  /** The PR head when the turn started. */
  headSha: string;
  state: TurnState;
  deadline: string;
  outcome: AgentResult["outcome"] | null;
};

export type Pause = "escalated" | "allowance" | "retries" | "blocked";

export type Situation = {
  now: string;
  pr: { headSha: string; draft: boolean };
  paused: boolean;
  /** The workflow's turns since it started or was last resumed, oldest first. */
  turns: Turn[];
  /** The latest verified agent review of the current head. */
  review: { outcome: "clean" | "findings"; turnId: number } | null;
  /** CI on the current head, or null until it's read. */
  checks: Checks | null;
  rate: RateLimit | null;
  runningTurns: number;
  limits: {
    maxConcurrentTurns: number;
    maxAttempts: number;
    maxReviews: number;
    maxRevisions: number;
    rateFloor: number;
  };
};

export type Action =
  | { kind: "wait"; why: string }
  | { kind: "interrupt"; turnId: number }
  | { kind: "dispatch"; role: Role; reason: Reason; attempt: number }
  | { kind: "read-checks" }
  | { kind: "pause"; pause: Pause }
  | { kind: "ready" };

/** The next step for one PR. Every workflow decision is made here. */
export function decide(s: Situation): Action {
  // A running turn's deadline holds even if the PR becomes a draft.
  const last = s.turns.at(-1);
  if (last?.state === "running") {
    return s.now >= last.deadline
      ? { kind: "interrupt", turnId: last.id }
      : { kind: "wait", why: `${last.role} running` };
  }
  if (s.paused) return { kind: "wait", why: "paused" };
  if (s.pr.draft) return { kind: "wait", why: "draft" };

  // Agents share the controller's GitHub rate limit, so a low limit holds back new work until
  // it resets rather than letting turns fail and use up their retries.
  const rateLow =
    s.rate !== null && s.rate.remaining < s.limits.rateFloor && s.now < s.rate.resetAt;
  const dispatch = (role: Role, reason: Reason, attempt: number): Action => {
    if (s.runningTurns >= s.limits.maxConcurrentTurns)
      return { kind: "wait", why: "turn slots full" };
    if (rateLow) return { kind: "wait", why: "GitHub rate limit low" };
    return { kind: "dispatch", role, reason, attempt };
  };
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

  if (s.checks === null) {
    return rateLow ? { kind: "wait", why: "GitHub rate limit low" } : { kind: "read-checks" };
  }
  if (s.checks === "pending") return { kind: "wait", why: "CI running" };
  if (s.checks === "failed") return revise("ci");
  return { kind: "ready" };
}
