import { describe, expect, it } from "vitest";
import { type Action, decide, type Situation, type Turn } from "../src/decide.ts";

const head = "b".repeat(40);
const older = "a".repeat(40);
const now = "2026-12-03T12:00:00.000Z";
const later = "2026-12-03T12:30:00.000Z";
const earlier = "2026-12-03T11:30:00.000Z";

const base: Situation = {
  now,
  pr: { headSha: head, draft: false },
  paused: false,
  turns: [],
  review: null,
  checks: null,
  rate: { limit: 5000, remaining: 4000, resetAt: later },
  runningTurns: 0,
  limits: {
    maxConcurrentTurns: 2,
    maxAttempts: 3,
    maxReviews: 3,
    maxRevisions: 2,
    rateFloor: 1000,
  },
};

let nextId = 1;
function turn(fields: Partial<Turn>): Turn {
  return {
    id: nextId++,
    role: "reviewer",
    reason: "review",
    attempt: 1,
    headSha: head,
    state: "succeeded",
    deadline: later,
    outcome: "findings",
    ...fields,
  };
}

const reviewed = turn({ outcome: "findings" });
const revised = turn({ role: "implementer", reason: "findings", outcome: "done" });
const reviewedAgain = turn({ outcome: "clean" });
const dispatch = (role: Turn["role"], reason: Turn["reason"], attempt = 1): Action => ({
  kind: "dispatch",
  role,
  reason,
  attempt,
});

const cases: [string, Partial<Situation>, Action][] = [
  // Starting out
  ["a new PR gets a review", {}, dispatch("reviewer", "review")],
  ["a draft waits", { pr: { headSha: head, draft: true } }, { kind: "wait", why: "draft" }],
  ["a paused workflow waits", { paused: true }, { kind: "wait", why: "paused" }],

  // Running turns
  [
    "a running turn is left alone before its deadline",
    { turns: [turn({ state: "running", outcome: null })] },
    { kind: "wait", why: "reviewer running" },
  ],
  [
    "a running turn past its deadline is interrupted",
    { turns: [turn({ id: 50, state: "running", outcome: null, deadline: earlier })] },
    { kind: "interrupt", turnId: 50 },
  ],
  [
    "a running turn past its deadline is interrupted after the PR becomes a draft",
    {
      pr: { headSha: head, draft: true },
      turns: [turn({ id: 51, state: "running", outcome: null, deadline: earlier })],
    },
    { kind: "interrupt", turnId: 51 },
  ],

  // Retries
  [
    "an unknown turn is retried as a fresh attempt",
    { turns: [turn({ state: "unknown", outcome: null })] },
    dispatch("reviewer", "review", 2),
  ],
  [
    "a failed Implementer turn is retried with its reason",
    {
      turns: [
        reviewed,
        turn({ role: "implementer", reason: "ci", state: "failed", outcome: null }),
      ],
    },
    dispatch("implementer", "ci", 2),
  ],
  [
    "the last allowed attempt failing pauses for retries",
    { turns: [turn({ state: "failed", outcome: null, attempt: 3 })] },
    { kind: "pause", pause: "retries" },
  ],
  [
    "a failed turn on an older head isn't retried; the new head gets a review",
    { turns: [turn({ state: "failed", outcome: null, attempt: 3, headSha: older })] },
    dispatch("reviewer", "review"),
  ],

  // Agent reports
  [
    "a blocked agent pauses the workflow",
    { turns: [turn({ outcome: "blocked" })] },
    { kind: "pause", pause: "blocked" },
  ],
  [
    "an escalated finding pauses the workflow",
    { turns: [reviewed, turn({ role: "implementer", outcome: "escalated" })] },
    { kind: "pause", pause: "escalated" },
  ],

  // Review gate
  [
    "findings on the head go to the Implementer",
    { turns: [reviewed], review: { outcome: "findings", turnId: reviewed.id } },
    dispatch("implementer", "findings"),
  ],
  [
    "a review after an Implementer turn is needed even when the head didn't change",
    { turns: [reviewed, revised], review: { outcome: "findings", turnId: reviewed.id } },
    dispatch("reviewer", "review"),
  ],
  [
    "a new head with no review of its own gets one, even after a review of an older head",
    { turns: [turn({ headSha: older })], review: null },
    dispatch("reviewer", "review"),
  ],
  [
    "used-up reviews pause for allowance",
    { turns: [turn({}), turn({}), turn({}), revised], review: null },
    { kind: "pause", pause: "allowance" },
  ],
  [
    "retries don't count against the review allowance",
    { turns: [turn({}), turn({ attempt: 2 }), turn({ attempt: 3 })], review: null },
    dispatch("reviewer", "review"),
  ],
  [
    "used-up revisions pause for allowance",
    {
      turns: [
        turn({ id: 101, role: "implementer", outcome: "done" }),
        turn({ id: 102, role: "implementer", outcome: "done" }),
        turn({ id: 103, outcome: "findings" }),
      ],
      review: { outcome: "findings", turnId: 103 },
    },
    { kind: "pause", pause: "allowance" },
  ],

  // CI
  [
    "a clean review leads to reading checks",
    { turns: [reviewedAgain], review: { outcome: "clean", turnId: reviewedAgain.id } },
    { kind: "read-checks" },
  ],
  [
    "pending CI waits",
    {
      turns: [reviewedAgain],
      review: { outcome: "clean", turnId: reviewedAgain.id },
      checks: "pending",
    },
    { kind: "wait", why: "CI running" },
  ],
  [
    "failed CI goes to the Implementer",
    {
      turns: [reviewedAgain],
      review: { outcome: "clean", turnId: reviewedAgain.id },
      checks: "failed",
    },
    dispatch("implementer", "ci"),
  ],
  [
    "a clean review and passing CI on the head is ready",
    {
      turns: [reviewedAgain],
      review: { outcome: "clean", turnId: reviewedAgain.id },
      checks: "passed",
    },
    { kind: "ready" },
  ],

  // Shared capacity
  [
    "full turn slots hold back a dispatch",
    { runningTurns: 2 },
    { kind: "wait", why: "turn slots full" },
  ],
  [
    "a low shared rate limit holds back a dispatch",
    { rate: { limit: 5000, remaining: 999, resetAt: later } },
    { kind: "wait", why: "GitHub rate limit low" },
  ],
  [
    "a low shared rate limit holds back check reads",
    {
      turns: [reviewedAgain],
      review: { outcome: "clean", turnId: reviewedAgain.id },
      rate: { limit: 5000, remaining: 10, resetAt: later },
    },
    { kind: "wait", why: "GitHub rate limit low" },
  ],
  [
    "a low limit that has since reset doesn't hold anything back",
    { rate: { limit: 5000, remaining: 10, resetAt: earlier } },
    dispatch("reviewer", "review"),
  ],
  [
    "a low rate limit doesn't stop a running turn's deadline",
    {
      turns: [turn({ id: 60, state: "running", outcome: null, deadline: earlier })],
      rate: { limit: 5000, remaining: 0, resetAt: later },
    },
    { kind: "interrupt", turnId: 60 },
  ],
];

describe("decide", () => {
  it.each(cases)("%s", (_name, situation, expected) => {
    expect(decide({ ...base, ...situation })).toEqual(expected);
  });
});
