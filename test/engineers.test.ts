import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  parseClaudeOutput,
  parseCodexOutput,
  parseOpenCodeOutput,
  readResult,
  resultSchema,
  turnCommand,
  turnPrompt,
} from "../src/engineers.ts";

// Real output from the pinned CLIs on the engineer VM, run with each role's result schema.
// claude-ok.out keeps the stray fragment Claude Code wrote after its JSON line. opencode-ok.out
// ran a tool before its final message, and opencode-err.out asked for a model OpenCode lacks.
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

describe("parseOpenCodeOutput", () => {
  it("reads the last text as the final message", () => {
    expect(parseOpenCodeOutput(output("opencode-ok.out"))).toEqual({ ok: true, value: recorded });
  });

  it("reports an error", () => {
    expect(parseOpenCodeOutput(output("opencode-err.out"))).toEqual({
      ok: false,
      error: "OpenCode failed: Model unavailable: nope/missing",
    });
  });

  it("reports a turn cut off while it was calling tools", () => {
    const cut = output("opencode-ok.out").split("\n").slice(0, 3).join("\n");
    expect(parseOpenCodeOutput(cut)).toEqual({
      ok: false,
      error: "OpenCode didn't complete its turn",
    });
  });

  it("reports a final message that isn't JSON", () => {
    const prose = output("opencode-ok.out").replace(
      /"text":"\{.*?\}","time"/,
      '"text":"All done.","time"',
    );
    expect(parseOpenCodeOutput(prose)).toEqual({
      ok: false,
      error: "OpenCode's final message isn't JSON",
    });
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

  it("runs OpenCode with a private server, passing the model unchanged and effort as its variant", () => {
    const command = turnCommand({
      provider: "opencode",
      model: "gateway/claude-opus-5-5",
      effort: "high",
    });
    expect(command).toBe(
      `mkdir -p tmp && export TMPDIR="$PWD/tmp" && ` +
        `opencode run --format json --auto --standalone --archived --model 'gateway/claude-opus-5-5#high'` +
        ` "$(cat prompt.md)" </dev/null >output 2>stderr; echo $? >exit`,
    );
  });

  it("leaves effort to the model's default when it isn't set", () => {
    expect(turnCommand({ provider: "opencode", model: "opencode/big-pickle" })).toContain(
      "--model 'opencode/big-pickle' ",
    );
    expect(turnCommand({ provider: "claude", model: "haiku" })).not.toContain("--effort");
    expect(turnCommand({ provider: "codex", model: "gpt-6-luna" })).not.toContain(
      "model_reasoning_effort",
    );
  });
});

describe("turnPrompt", () => {
  it("asks OpenCode for the result as JSON matching the role's schema", () => {
    const text = turnPrompt(
      { provider: "opencode", model: "opencode/big-pickle" },
      "reviewer",
      "Review.",
    );
    expect(text.startsWith("Review.\n")).toBe(true);
    expect(text).toContain(JSON.stringify(resultSchema("reviewer")));
  });

  it("leaves the prompt alone for CLIs that enforce the schema", () => {
    expect(turnPrompt({ provider: "codex", model: "gpt-6-luna" }, "implementer", "Fix.")).toBe(
      "Fix.",
    );
  });
});
