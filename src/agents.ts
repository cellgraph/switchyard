import type { Agent } from "./config.ts";

export type Role = "reviewer" | "implementer";

export type ReviewerResult = {
  outcome: "clean" | "findings" | "blocked";
  headSha: string;
  reviewId: number | null;
  summary: string;
};
export type ImplementerResult = {
  outcome: "done" | "escalated" | "blocked";
  headSha: string;
  summary: string;
};
export type AgentResult = ReviewerResult | ImplementerResult;

const outcomes: Record<Role, string[]> = {
  reviewer: ["clean", "findings", "blocked"],
  implementer: ["done", "escalated", "blocked"],
};

/** The shape each role's final message must take. Both CLIs enforce it. */
export function resultSchema(role: Role) {
  const properties: Record<string, unknown> = {
    outcome: { type: "string", enum: outcomes[role] },
    headSha: { type: "string" },
    summary: { type: "string" },
  };
  if (role === "reviewer") properties.reviewId = { type: ["integer", "null"] };
  return {
    type: "object",
    additionalProperties: false,
    required: Object.keys(properties),
    properties,
  };
}

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * The shell command that runs a turn in its directory, which holds prompt.md and schema.json.
 * It leaves the CLI's output in `output` and its exit status in `exit`. A missing `exit` means
 * the turn was interrupted.
 */
export function turnCommand(agent: Agent): string {
  const cli =
    agent.provider === "claude"
      ? `claude -p "$(cat prompt.md)" --model ${quote(agent.model)}` +
        (agent.effort ? ` --effort ${quote(agent.effort)}` : "") +
        ` --output-format json --json-schema "$(cat schema.json)"` +
        ` --dangerously-skip-permissions --no-session-persistence`
      : `codex exec --json --output-schema schema.json --dangerously-bypass-approvals-and-sandbox` +
        ` --skip-git-repo-check --ephemeral -m ${quote(agent.model)}` +
        (agent.effort ? ` -c ${quote(`model_reasoning_effort="${agent.effort}"`)}` : "") +
        ` "$(cat prompt.md)"`;
  return `${cli} </dev/null >output 2>stderr; echo $? >exit`;
}

export type Parsed = { ok: true; value: unknown } | { ok: false; error: string };

function jsonLines(text: string): Record<string, unknown>[] {
  const objects: Record<string, unknown>[] = [];
  for (const line of text.split("\n")) {
    try {
      const value: unknown = JSON.parse(line);
      if (typeof value === "object" && value !== null)
        objects.push(value as Record<string, unknown>);
    } catch {
      // Claude Code 2.1.335 can leave a fragment of its result after the JSON line.
    }
  }
  return objects;
}

/** Parses `claude -p --output-format json` output. */
export function parseClaudeOutput(text: string): Parsed {
  const result = jsonLines(text).findLast((line) => line.type === "result");
  if (result === undefined) return { ok: false, error: "Claude wrote no result" };
  if (result.is_error === true) {
    return { ok: false, error: `Claude failed: ${String(result.result).slice(0, 300)}` };
  }
  if (result.structured_output === undefined) {
    return { ok: false, error: "Claude's result has no structured output" };
  }
  return { ok: true, value: result.structured_output };
}

/** Parses `codex exec --json` output. */
export function parseCodexOutput(text: string): Parsed {
  const events = jsonLines(text);
  const failed = events.findLast((event) => event.type === "turn.failed");
  if (failed !== undefined) {
    const message = (failed.error as { message?: unknown } | undefined)?.message;
    return { ok: false, error: `Codex failed: ${String(message).slice(0, 300)}` };
  }
  if (!events.some((event) => event.type === "turn.completed")) {
    return { ok: false, error: "Codex didn't complete its turn" };
  }
  const message = events.findLast(
    (event) =>
      event.type === "item.completed" &&
      (event.item as { type?: unknown })?.type === "agent_message",
  );
  const body = (message?.item as { text?: unknown } | undefined)?.text;
  if (typeof body !== "string") return { ok: false, error: "Codex wrote no final message" };
  try {
    return { ok: true, value: JSON.parse(body) };
  } catch {
    return { ok: false, error: "Codex's final message isn't JSON" };
  }
}

/** Checks a parsed result against the role's schema, which the CLIs should already enforce. */
export function readResult(role: Role, value: unknown): AgentResult | string {
  const result = value as Record<string, unknown> | null;
  if (
    typeof result !== "object" ||
    result === null ||
    !outcomes[role].includes(result.outcome as string) ||
    typeof result.headSha !== "string" ||
    typeof result.summary !== "string"
  ) {
    return `The ${role}'s result doesn't match its schema`;
  }
  if (role === "implementer") return result as ImplementerResult;
  if (!(result.reviewId === null || Number.isInteger(result.reviewId))) {
    return "The reviewer's result has no review ID";
  }
  if (result.outcome !== "blocked" && result.reviewId === null) {
    return "The reviewer reported an outcome without a published review";
  }
  return result as ReviewerResult;
}
