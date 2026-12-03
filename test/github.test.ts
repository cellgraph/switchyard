import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parsePullRequests } from "../src/github.ts";

// A real GET /repos/cellgraph/switchyard/pulls?state=open response.
const openPulls: unknown = JSON.parse(
  readFileSync(new URL("fixtures/pulls-open.json", import.meta.url), "utf8"),
);

describe("parsePullRequests", () => {
  it.each([
    ["the canonical name", "cellgraph/switchyard", true],
    ["a name in another case", "CellGraph/Switchyard", true],
    ["another repository", "cellgraph/switchyard-infra", false],
  ])("matches the head repository against %s", (_name, repository, sameRepository) => {
    expect(parsePullRequests(openPulls, repository)).toEqual([
      {
        number: 71,
        headSha: expect.stringMatching(/^[0-9a-f]{40}$/),
        draft: false,
        sameRepository,
      },
    ]);
  });
});
