import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCheckRuns, parsePullRequests, parseReviews } from "../src/github.ts";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8"));

// A real GET /repos/cellgraph/switchyard/pulls?state=open response.
const openPulls = fixture("pulls-open.json");
// Real responses for a smoke-test PR in the fixture repository, reviewed by an agent through
// the exe.dev GitHub integration.
const reviews = fixture("reviews.json");
const checkRuns = fixture("check-runs.json") as { check_runs: Record<string, unknown>[] };

describe("parsePullRequests", () => {
  it.each([
    ["the canonical name", "cellgraph/switchyard", true],
    ["a name in another case", "CellGraph/Switchyard", true],
    ["another repository", "cellgraph/switchyard-infra", false],
  ])("matches the head repository against %s", (_name, repository, sameRepository) => {
    expect(parsePullRequests(openPulls, repository)).toEqual([
      {
        number: 71,
        url: "https://github.com/cellgraph/switchyard/pull/71",
        headSha: expect.stringMatching(/^[0-9a-f]{40}$/),
        draft: false,
        sameRepository,
      },
    ]);
  });
});

describe("parseReviews", () => {
  it("reads the agent's review, its author and the commit it reviewed", () => {
    expect(parseReviews(reviews)).toEqual([
      {
        id: 6164297234,
        author: "exe-dev-github-integration[bot]",
        commitId: "9c87347bc2df1afcca1b61a07f60ca9f28118573",
      },
    ]);
  });
});

describe("parseCheckRuns", () => {
  const run = checkRuns.check_runs[0]!;
  const runs = (...list: Record<string, unknown>[]) => ({ ...checkRuns, check_runs: list });
  const pending = { ...run, status: "in_progress", conclusion: null };

  it.each([
    ["the recorded successful run", checkRuns, "passed"],
    ["no runs yet", runs(), "pending"],
    ["a run in progress", runs(run, pending), "pending"],
    ["a failed run", runs(run, { ...run, conclusion: "failure" }), "failed"],
    [
      "a failure beside a pending run",
      runs(pending, { ...run, conclusion: "timed_out" }),
      "failed",
    ],
    [
      "skipped and neutral runs",
      runs({ ...run, conclusion: "skipped" }, { ...run, conclusion: "neutral" }),
      "passed",
    ],
  ])("treats %s as %s", (_name, data, expected) => {
    expect(parseCheckRuns(data)).toBe(expected);
  });
});
