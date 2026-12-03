import { describe, expect, it } from "vitest";
import type { OpenPullRequest } from "../src/github.ts";
import { reconcile, type Change, type TrackedPullRequest } from "../src/reconcile.ts";

const a = "a".repeat(40);
const b = "b".repeat(40);
const tracked = (number: number, headSha = a, draft = false): TrackedPullRequest => ({
  number,
  headSha,
  draft,
});
const open = (
  number: number,
  headSha = a,
  draft = false,
  sameRepository = true,
): OpenPullRequest => ({
  number,
  headSha,
  draft,
  sameRepository,
});

const cases: [string, TrackedPullRequest[], OpenPullRequest[], Change[]][] = [
  ["nothing tracked or open", [], [], []],
  ["new PR is tracked", [], [open(1)], [{ kind: "track", pullRequest: tracked(1) }]],
  [
    "new draft is tracked as draft",
    [],
    [open(1, a, true)],
    [{ kind: "track", pullRequest: tracked(1, a, true) }],
  ],
  ["unchanged PR has no change", [tracked(1)], [open(1)], []],
  [
    "new head is tracked",
    [tracked(1)],
    [open(1, b)],
    [{ kind: "track", pullRequest: tracked(1, b) }],
  ],
  [
    "ready for review is tracked",
    [tracked(1, a, true)],
    [open(1)],
    [{ kind: "track", pullRequest: tracked(1) }],
  ],
  [
    "PR missing from the open list is closed",
    [tracked(1), tracked(2)],
    [open(2)],
    [{ kind: "close", number: 1 }],
  ],
  ["fork PR is not tracked", [], [open(3, a, false, false)], []],
  [
    "tracked PR now from a fork is closed",
    [tracked(3)],
    [open(3, a, false, false)],
    [{ kind: "close", number: 3 }],
  ],
];

describe("reconcile", () => {
  it.each(cases)("%s", (_name, before, snapshot, expected) => {
    expect(reconcile(before, snapshot)).toEqual(expected);
  });
});
