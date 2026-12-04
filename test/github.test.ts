import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  parseBranchNames,
  parseChecksFailed,
  parsePullRequest,
  parsePullRequests,
  parseRepository,
  parseReviews,
} from "../src/github.ts";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8"));

// A real GET /repos/cellgraph/switchyard/pulls?state=open response.
const openPulls = fixture("pulls-open.json");
// Real responses for a smoke-test PR in the fixture repository, reviewed by an agent through
// the exe.dev GitHub integration.
const reviews = fixture("reviews.json");
const checkRuns = fixture("check-runs.json") as { check_runs: Record<string, unknown>[] };
// A real GET /repos/cellgraph/switchyard/pulls/76: an increment PR merged into its plan branch.
const merged = fixture("pull-merged.json") as Record<string, unknown>;
// A real GET /repos/cellgraph/switchyard-phase-d-fixture.
const repository = fixture("repository.json");
// A real GET commits/{sha}/branches-where-head.
const branchesAtHead = fixture("branches-where-head.json");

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
        head: "feat/007-1-foundation",
        base: "plan/007-unattended-plan-execution",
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

describe("parseChecksFailed", () => {
  const run = checkRuns.check_runs[0]!;
  const runs = (...list: Record<string, unknown>[]) => ({ ...checkRuns, check_runs: list });
  const pending = { ...run, status: "in_progress", conclusion: null };

  it.each([
    ["the recorded successful run", checkRuns, false],
    ["no runs", runs(), false],
    ["a run in progress", runs(run, pending), false],
    ["a failed run", runs(run, { ...run, conclusion: "failure" }), true],
    ["a failure beside a pending run", runs(pending, { ...run, conclusion: "timed_out" }), true],
    [
      "skipped and neutral runs",
      runs({ ...run, conclusion: "skipped" }, { ...run, conclusion: "neutral" }),
      false,
    ],
  ])("treats %s as failed: %s", (_name, data, expected) => {
    expect(parseChecksFailed(data)).toBe(expected);
  });
});

describe("parsePullRequest", () => {
  it("reads a merged PR", () => {
    expect(parsePullRequest(merged)).toEqual({
      number: 76,
      url: "https://github.com/cellgraph/switchyard/pull/76",
      merged: true,
    });
  });

  it("reads a PR closed without merging", () => {
    expect(parsePullRequest({ ...merged, merged: false, merged_at: null }).merged).toBe(false);
  });
});

describe("parseRepository", () => {
  it("reads the default branch and web URL", () => {
    expect(parseRepository(repository)).toEqual({
      defaultBranch: "main",
      url: "https://github.com/cellgraph/switchyard-phase-d-fixture",
    });
  });
});

describe("parseBranchNames", () => {
  it("reads the branches at a commit", () => {
    expect(parseBranchNames(branchesAtHead)).toEqual(["main"]);
    expect(parseBranchNames([])).toEqual([]);
  });

  it("rejects an unexpected shape", () => {
    expect(() => parseBranchNames({ message: "Not Found" })).toThrow();
  });
});
