import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { incrementBranch, planBranch, planIncrement, planTitle } from "../src/plan.ts";

// The smoke test's plan, as it is on the fixture repository's default branch.
const plan = readFileSync(new URL("fixtures/plan.md", import.meta.url), "utf8");

describe("planBranch", () => {
  it.each([
    ["docs/plans/007-unattended-plan-execution.md", "plan/007-unattended-plan-execution"],
    ["docs/plans/001-statistics.md", "plan/001-statistics"],
    ["docs/plans/001-statistics.txt", null],
    ["docs/plans/.md", null],
    ["docs/plans/001 statistics.md", null],
  ])("names the branch for %s", (path, branch) => {
    expect(planBranch(path)).toBe(branch);
  });
});

describe("incrementBranch", () => {
  it("names each increment's branch outside plan/", () => {
    expect(incrementBranch("plan/001-statistics", 2)).toBe("increment/001-statistics/2");
  });
});

describe("planIncrement", () => {
  it("reads an increment up to the next one", () => {
    const first = planIncrement(plan, 1)!;
    expect(first.title).toBe("Count");
    expect(first.text).toMatch(/^### 1\. Count\n/);
    expect(first.text).toMatch(/\*\*Out of scope:\*\* Changes to `totals.mjs`\.$/);
    expect(first.text).not.toContain("Mean");
  });

  it("reads the last increment to the end of the plan", () => {
    const last = planIncrement(plan, 2)!;
    expect(last.title).toBe("Mean");
    expect(last.text).toContain("`mean([2, 4])` returns 3.");
    expect(last.text).toMatch(/Handling an empty list\. Changes to `totals.mjs`\.$/);
  });

  it("has no increment past the last", () => {
    expect(planIncrement(plan, 3)).toBeNull();
  });

  it("doesn't take increment 1 for increment 10", () => {
    expect(planIncrement("### 10. Tenth\n\nText", 1)).toBeNull();
  });
});

describe("planTitle", () => {
  it("reads the plan's title", () => {
    expect(planTitle(plan)).toBe("Plan 001 — Statistics");
  });
});
