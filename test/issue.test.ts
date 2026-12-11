import { describe, expect, it } from "vitest";
import { issueProblems } from "../src/issue.ts";

const goal = "**Goal:** One command turns an issue into a PR.";
const done = "**Done when:**\n\n- `switchyard issue start` starts a run.\n- `status` shows it.";
const noGoal = "a **Goal:** line that states the goal";
const noChecks = "a **Done when:** line followed by a list of checks";

describe("issueProblems", () => {
  it.each<[string, string, string[]]>([
    ["an issue written like a plan increment", `${goal}\n\n${done}`, []],
    [
      "one written on Windows, with CRLF line ends",
      `${goal}\n\n${done}`.replace(/\n/g, "\r\n"),
      [],
    ],
    ["checks right below the heading, with other list markers", `${goal}\n**Done when:**\n* a`, []],
    ["an empty description", "", [noGoal, noChecks]],
    ["a Goal with no text", `**Goal:**\n\n${done}`, [noGoal]],
    ["no Done-when checks", goal, [noChecks]],
    ["a Done-when heading without a list", `${goal}\n\n**Done when:**\n\nIt works.`, [noChecks]],
    ["prose instead of the format", "Goal: make it work. Done when it works.", [noGoal, noChecks]],
  ])("%s", (_name, body, problems) => {
    expect(issueProblems(body)).toEqual(problems);
  });
});
