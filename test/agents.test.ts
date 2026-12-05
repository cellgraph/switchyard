import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseClaudeOutput, parseCodexOutput, readResult, turnCommand } from "../src/agents.ts";

// Real output from the pinned CLIs on the agent VM, run with each role's result schema.
// claude-ok.out keeps the stray fragment Claude Code wrote after its JSON line.
const output = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8");

const recorded = { outcome: "clean", headSha: "abc123", reviewId: 42, summary: "hello" };

describe("parseClaudeOutput", () => {
  it("reads the structured result", () => {
    expect(parseClaudeOutput(output("claude-ok.out"))).toEqual({ ok: true, value: recorded });
  });

  it("reports an error result", () => {
    expect(parseClaudeOutput(output("claude-err.out"))).toEqual({
      ok: false,
      error: expect.stringContaining("issue with the selected model"),
    });
  });

  it("reports output with no result", () => {
    expect(parseClaudeOutput("")).toEqual({ ok: false, error: "Claude wrote no result" });
  });
});

describe("parseCodexOutput", () => {
  it("reads the final message", () => {
    expect(parseCodexOutput(output("codex-ok.out"))).toEqual({ ok: true, value: recorded });
  });

  it("reports a failed turn", () => {
    expect(parseCodexOutput(output("codex-err.out"))).toEqual({
      ok: false,
      error: expect.stringContaining("not supported when using Codex with a ChatGPT account"),
    });
  });

  it("reports a turn cut off before it completed", () => {
    const cut = output("codex-ok.out").split("\n").slice(0, 3).join("\n");
    expect(parseCodexOutput(cut)).toEqual({ ok: false, error: "Codex didn't complete its turn" });
  });
});

describe("readResult", () => {
  it.each([
    ["reviewer", recorded, recorded],
    [
      "reviewer",
      { ...recorded, outcome: "blocked", reviewId: null },
      { ...recorded, outcome: "blocked", reviewId: null },
    ],
    [
      "reviewer",
      { ...recorded, reviewId: null },
      "The reviewer reported an outcome without a published review",
    ],
    [
      "reviewer",
      { ...recorded, outcome: "done" },
      "The reviewer's result doesn't match its schema",
    ],
    [
      "implementer",
      { outcome: "escalated", headSha: "abc123", summary: "x" },
      { outcome: "escalated", headSha: "abc123", summary: "x" },
    ],
    [
      "implementer",
      { outcome: "clean", headSha: "abc123", summary: "x" },
      "The implementer's result doesn't match its schema",
    ],
  ] as const)("checks a %s result %j", (role, value, expected) => {
    expect(readResult(role, value)).toEqual(expected);
  });
});

describe("turnCommand", () => {
  it("passes effort to Claude", () => {
    const command = turnCommand({ provider: "claude", model: "claude-opus-5-5", effort: "high" });
    expect(command).toContain("--model 'claude-opus-5-5' --effort 'high'");
  });

  it("passes effort to Codex as its reasoning effort", () => {
    const command = turnCommand({ provider: "codex", model: "gpt-6.2-sol", effort: "high" });
    expect(command).toContain(`-m 'gpt-6.2-sol' -c 'model_reasoning_effort="high"'`);
  });

  it("leaves effort to the model's default when it isn't set", () => {
    expect(turnCommand({ provider: "claude", model: "haiku" })).not.toContain("--effort");
    expect(turnCommand({ provider: "codex", model: "gpt-6-luna" })).not.toContain(
      "model_reasoning_effort",
    );
  });
});
