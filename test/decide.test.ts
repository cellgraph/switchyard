import { describe, expect, it } from "vitest";
import {
  type Action,
  decide,
  decideIssue,
  decidePlan,
  type IssueAction,
  type IssueSituation,
  type PlanAction,
  type PlanSituation,
  type Situation,
  type Turn,
  workedOn,
} from "../src/decide.ts";
import type { OpenPullRequest } from "../src/github.ts";

const head = "b".repeat(40);
const older = "a".repeat(40);
const now = "2026-12-03T12:00:00.000Z";
const later = "2026-12-03T12:30:00.000Z";
const earlier = "2026-12-03T11:30:00.000Z";

const base: Situation = {
  now,
  pr: { headSha: head, draft: false },
  increment: false,
  paused: false,
  turns: [],
  review: null,
  checksFailed: null,
  full: { reviewer: null, implementer: null },
  limits: {
    maxAttempts: 3,
    maxReviews: 3,
    maxRevisions: 2,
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

  // Engineer reports
  [
    "a blocked engineer pauses the workflow",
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

  // CI and the ready head (ADR-0009)
  [
    "a clean review leads to reading checks",
    { turns: [reviewedAgain], review: { outcome: "clean", turnId: reviewedAgain.id } },
    { kind: "read-checks" },
  ],
  [
    "failed checks go to the Implementer",
    {
      turns: [reviewedAgain],
      review: { outcome: "clean", turnId: reviewedAgain.id },
      checksFailed: true,
    },
    dispatch("implementer", "ci"),
  ],
  [
    "a clean review with no failed checks is ready, whether checks are pending, passed or absent",
    {
      turns: [reviewedAgain],
      review: { outcome: "clean", turnId: reviewedAgain.id },
      checksFailed: false,
    },
    { kind: "ready" },
  ],

  // Increment PRs
  [
    "an increment PR with a clean review and no failed checks is merged",
    {
      increment: true,
      turns: [reviewedAgain],
      review: { outcome: "clean", turnId: reviewedAgain.id },
      checksFailed: false,
    },
    { kind: "merge" },
  ],
  [
    "an increment PR with failed checks goes to the Implementer instead of merging",
    {
      increment: true,
      turns: [reviewedAgain],
      review: { outcome: "clean", turnId: reviewedAgain.id },
      checksFailed: true,
    },
    dispatch("implementer", "ci"),
  ],
  [
    "an increment PR with findings goes to the Implementer instead of merging",
    { increment: true, turns: [reviewed], review: { outcome: "findings", turnId: reviewed.id } },
    dispatch("implementer", "findings"),
  ],
  [
    "an increment PR whose newest head has no review gets one before merging",
    { increment: true, turns: [turn({ headSha: older, outcome: "clean" })], review: null },
    dispatch("reviewer", "review"),
  ],

  // Capacity
  [
    "a full environment holds back a dispatch to its engineer",
    { full: { reviewer: "fast", implementer: null } },
    { kind: "wait", why: "turn slots full in fast" },
  ],
  [
    "a full environment doesn't hold back a turn whose engineer runs in another",
    {
      turns: [reviewed],
      review: { outcome: "findings", turnId: reviewed.id },
      full: { reviewer: "fast", implementer: null },
    },
    dispatch("implementer", "findings"),
  ],
  [
    "a retry waits for its engineer's environment",
    {
      turns: [turn({ state: "failed", outcome: null })],
      full: { reviewer: "fast", implementer: null },
    },
    { kind: "wait", why: "turn slots full in fast" },
  ],
];

describe("decide", () => {
  it.each(cases)("%s", (_name, situation, expected) => {
    expect(decide({ ...base, ...situation })).toEqual(expected);
  });
});

const plan: PlanSituation = {
  now,
  paused: false,
  finished: false,
  incrementPr: false,
  turns: [],
  hasIncrement: null,
  full: base.full,
  limits: base.limits,
};

const start = (fields: Partial<Turn>) =>
  turn({ role: "implementer", reason: "increment", headSha: null, outcome: "done", ...fields });
const startIncrement = (attempt = 1): PlanAction => ({
  kind: "dispatch",
  role: "implementer",
  reason: "increment",
  attempt,
});

const planCases: [string, Partial<PlanSituation>, PlanAction][] = [
  // Starting an increment
  [
    "an increment without a PR or turns reads the plan before it dispatches",
    {},
    { kind: "read-plan" },
  ],
  [
    "an increment in the plan starts with an Implementer turn",
    { hasIncrement: true },
    startIncrement(),
  ],
  [
    "a full environment holds back the start",
    { hasIncrement: true, full: { reviewer: null, implementer: "fast" } },
    { kind: "wait", why: "turn slots full in fast" },
  ],
  [
    "a full environment for another role doesn't hold back the start",
    { hasIncrement: true, full: { reviewer: "fast", implementer: null } },
    startIncrement(),
  ],
  ["after the last increment, the plan finishes", { hasIncrement: false }, { kind: "finish" }],
  [
    "a finished plan waits for the operator",
    { finished: true, hasIncrement: false },
    { kind: "wait", why: "plan PR open" },
  ],
  ["a paused plan waits", { paused: true }, { kind: "wait", why: "paused" }],

  // The increment's turn
  [
    "a running start is left alone before its deadline",
    { turns: [start({ state: "running", outcome: null })] },
    { kind: "wait", why: "implementer running" },
  ],
  [
    "a running start past its deadline is interrupted",
    { turns: [start({ id: 60, state: "running", outcome: null, deadline: earlier })] },
    { kind: "interrupt", turnId: 60 },
  ],
  [
    "an open increment PR waits for its own workflow to merge it",
    { incrementPr: true, turns: [start({})] },
    { kind: "wait", why: "increment PR open" },
  ],
  [
    "a failed start is retried, after reading the plan again",
    { turns: [start({ state: "failed", outcome: null })] },
    { kind: "read-plan" },
  ],
  [
    "a failed start is retried as a fresh attempt",
    { hasIncrement: true, turns: [start({ state: "unknown", outcome: null })] },
    startIncrement(2),
  ],
  [
    "a start that finished without an open PR is retried",
    { hasIncrement: true, turns: [start({ outcome: "done" })] },
    startIncrement(2),
  ],
  [
    "the last allowed attempt failing pauses for retries",
    { turns: [start({ state: "failed", outcome: null, attempt: 3 })] },
    { kind: "pause", pause: "retries" },
  ],
  [
    "a blocked Implementer pauses the plan",
    { turns: [start({ outcome: "blocked" })] },
    { kind: "pause", pause: "blocked" },
  ],
  [
    "an escalating Implementer pauses the plan",
    { turns: [start({ outcome: "escalated" })] },
    { kind: "pause", pause: "escalated" },
  ],
];

describe("decidePlan", () => {
  it.each(planCases)("%s", (_name, situation, expected) => {
    expect(decidePlan({ ...plan, ...situation })).toEqual(expected);
  });
});

const issue: IssueSituation = {
  now,
  paused: false,
  pr: false,
  turns: [],
  full: base.full,
  limits: base.limits,
};

const opens = (fields: Partial<Turn>) =>
  turn({ role: "implementer", reason: "issue", headSha: null, outcome: "done", ...fields });
const openPr = (attempt = 1): IssueAction => ({
  kind: "dispatch",
  role: "implementer",
  reason: "issue",
  attempt,
});

// The sweep ends the run when its issue closes, so that doesn't reach here.
const issueCases: [string, Partial<IssueSituation>, IssueAction][] = [
  ["a new run starts with an Implementer turn", {}, openPr()],
  [
    "a full environment holds back the start",
    { full: { reviewer: null, implementer: "fast" } },
    { kind: "wait", why: "turn slots full in fast" },
  ],
  [
    "a running turn is left alone before its deadline",
    { turns: [opens({ state: "running", outcome: null })] },
    { kind: "wait", why: "implementer running" },
  ],
  [
    "a running turn past its deadline is interrupted",
    { turns: [opens({ id: 70, state: "running", outcome: null, deadline: earlier })] },
    { kind: "interrupt", turnId: 70 },
  ],
  [
    "a failed turn is retried as a fresh attempt",
    { turns: [opens({ state: "failed", outcome: null })] },
    openPr(2),
  ],
  [
    "a turn that finished without an open labeled PR is retried",
    { turns: [opens({ outcome: "done" })] },
    openPr(2),
  ],
  [
    "the last allowed attempt failing pauses for retries",
    { turns: [opens({ state: "unknown", outcome: null, attempt: 3 })] },
    { kind: "pause", pause: "retries" },
  ],
  [
    "a blocked Implementer pauses the run",
    { turns: [opens({ outcome: "blocked" })] },
    { kind: "pause", pause: "blocked" },
  ],
  ["a paused run waits", { paused: true }, { kind: "wait", why: "paused" }],
  [
    "a run whose PR is open starts no more turns",
    { pr: true, turns: [opens({ outcome: "done" })] },
    { kind: "wait", why: "PR open" },
  ],
  [
    "the opening turn keeps its deadline once the PR is open",
    {
      pr: true,
      turns: [opens({ id: 70, state: "running", outcome: null, deadline: earlier })],
    },
    { kind: "interrupt", turnId: 70 },
  ],
];

describe("decideIssue", () => {
  it.each(issueCases)("%s", (_name, situation, expected) => {
    expect(decideIssue({ ...issue, ...situation })).toEqual(expected);
  });
});

describe("workedOn", () => {
  const pr = (fields: Partial<OpenPullRequest>): OpenPullRequest => ({
    number: 1,
    url: "https://github.com/o/r/pull/1",
    headSha: head,
    head: "feat/x",
    base: "main",
    draft: false,
    sameRepository: true,
    labels: [],
    ...fields,
  });
  type PlanPrs = Parameters<typeof workedOn>[1][number];
  const running: PlanPrs = { incrementPr: 1, pr: null };
  const ready: PlanPrs = { incrementPr: null, pr: { number: 1 } };

  it.each<[string, Partial<OpenPullRequest>, PlanPrs[], boolean]>([
    ["an unlabeled PR, such as Dependabot's", { labels: ["dependencies"] }, [], false],
    ["a PR labeled switchyard", { labels: ["dependencies", "switchyard"] }, [], true],
    ["a labeled PR from a fork", { labels: ["switchyard"], sameRepository: false }, [], false],
    [
      "a plan's current increment PR",
      { head: "increment/009-x/1", base: "plan/009-x" },
      [running],
      true,
    ],
    ["the plan PR", { head: "plan/009-x" }, [ready], true],
  ])("%s", (_name, fields, plans, expected) => {
    expect(workedOn([pr(fields)], plans).length === 1).toBe(expected);
  });
});
