import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  incrementBranch,
  operatorNotes,
  planBranch,
  planIncrement,
  planNotes,
  planTitle,
} from "../src/plan.ts";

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

describe("operatorNotes", () => {
  it.each([
    ["no notes", "## Design\n\nText", null],
    ["an empty section", "## Notes for the operator\n\n## Open questions", null],
    [
      "a section up to the next heading of its level",
      "## Design\n\n## Notes for the operator\n\nRun the migration.\n\n### Detail\n\nOnce.\n\n## Open questions\n\nNone.",
      "Run the migration.\n\n### Detail\n\nOnce.",
    ],
    [
      "a section with a fenced comment",
      "## Notes for the operator\n\n```sh\n# Restart the service\nsystemctl restart x\n```\n\nThen check.\n\n## Next",
      "```sh\n# Restart the service\nsystemctl restart x\n```\n\nThen check.",
    ],
    ["a section at the end", "Clean.\n\n### notes for the operator\r\nSet `X`.\r\n", "Set `X`."],
  ])("reads %s", (_name, text, notes) => {
    expect(operatorNotes(text)).toBe(notes);
  });
});

describe("planNotes", () => {
  it("gathers the notes from each PR's description and reviews", () => {
    expect(
      planNotes([
        { number: 3, body: "## Notes for the operator\n\nSet `X`.", reviews: [{ body: "Clean." }] },
        {
          number: 5,
          body: "",
          reviews: [{ body: "## Notes for the operator\n\nRotate the key." }],
        },
      ]),
    ).toBe("\n\n## Notes for the operator\n\nFrom #3:\n\nSet `X`.\n\nFrom #5:\n\nRotate the key.");
  });

  it("adds nothing without notes", () => {
    expect(planNotes([{ number: 3, body: "Design.", reviews: [] }])).toBe("");
  });
});
