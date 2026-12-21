import type { Engineer } from "./config.ts";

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
export type EngineerResult = ReviewerResult | ImplementerResult;

const outcomes: Record<Role, string[]> = {
  reviewer: ["clean", "findings", "blocked"],
  implementer: ["done", "escalated", "blocked"],
};

/**
 * The shape each role's final message must take. Claude Code and Codex enforce it. OpenCode has
 * no output-schema option, so its prompt asks for it.
 */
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
 * the turn was interrupted. TMPDIR points into the directory, so the turn's temporary files go
 * when cleaning removes everything there but Switchyard's own files.
 */
export function turnCommand(engineer: Engineer): string {
  let cli: string;
  if (engineer.provider === "claude") {
    cli =
      `claude -p "$(cat prompt.md)" --model ${quote(engineer.model)}` +
      (engineer.effort ? ` --effort ${quote(engineer.effort)}` : "") +
      ` --output-format json --json-schema "$(cat schema.json)"` +
      ` --dangerously-skip-permissions --no-session-persistence`;
  } else if (engineer.provider === "codex") {
    cli =
      `codex exec --json --output-schema schema.json --dangerously-bypass-approvals-and-sandbox` +
      ` --skip-git-repo-check --ephemeral -m ${quote(engineer.model)}` +
      (engineer.effort ? ` -c ${quote(`model_reasoning_effort="${engineer.effort}"`)}` : "") +
      ` "$(cat prompt.md)"`;
  } else {
    // --standalone runs a private server that ends with the turn. Without it, OpenCode starts or
    // joins a shared background server that outlives the turn's Rex session. Effort is
    // OpenCode's model variant.
    const model = engineer.effort ? `${engineer.model}#${engineer.effort}` : engineer.model;
    cli =
      `opencode run --format json --auto --standalone --archived --model ${quote(model)}` +
      ` "$(cat prompt.md)"`;
  }
  return `mkdir -p tmp && export TMPDIR="$PWD/tmp" && ${cli} </dev/null >output 2>stderr; echo $? >exit`;
}

/** The turn's prompt.md. OpenCode's asks for the final message as JSON matching schema.json. */
export function turnPrompt(engineer: Engineer, role: Role, text: string): string {
  if (engineer.provider !== "opencode") return text;
  return (
    `${text}\nYour final message must be only a JSON object with those fields, with no other ` +
    `text and no Markdown fence. It must match this JSON Schema, which schema.json in the ` +
    `directory you started in also holds:\n\n${JSON.stringify(resultSchema(role))}\n`
  );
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

/**
 * Parses `opencode run --format json` output: its last assistant text, once the last step has
 * stopped rather than gone on to call tools.
 */
export function parseOpenCodeOutput(text: string): Parsed {
  const events = jsonLines(text);
  const failed = events.findLast((event) => event.type === "error");
  if (failed !== undefined) {
    const message = (failed.error as { message?: unknown } | undefined)?.message;
    return { ok: false, error: `OpenCode failed: ${String(message).slice(0, 300)}` };
  }
  const finish = events.findLast((event) => event.type === "step_finish");
  const reason = (finish?.part as { reason?: unknown } | undefined)?.reason;
  if (finish === undefined || reason === "tool-calls") {
    return { ok: false, error: "OpenCode didn't complete its turn" };
  }
  const message = events.findLast((event) => event.type === "text");
  const body = (message?.part as { text?: unknown } | undefined)?.text;
  if (typeof body !== "string") return { ok: false, error: "OpenCode wrote no final message" };
  try {
    return { ok: true, value: JSON.parse(body) };
  } catch {
    return { ok: false, error: "OpenCode's final message isn't JSON" };
  }
}

/** Checks a parsed result against the role's schema. Claude Code and Codex already enforce it. */
export function readResult(role: Role, value: unknown): EngineerResult | string {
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
