import type { AgentContext } from "./agent.ts";
import { createClaudeAgent } from "./claude-agent.ts";
import { createCodexAgent } from "./codex-agent.ts";

export function createNativeAgent(context: AgentContext, env?: Record<string, string>) {
  return context.provider === "codex"
    ? createCodexAgent(context, env)
    : createClaudeAgent(context, env);
}
