import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parseAgentContext } from "../src/agent-config.ts";
import { loadConfig } from "../src/config.ts";

it.each([false, true])(
  "loads named role mappings with legacy or shared App identity (App=%s)",
  (app) => {
    const dir = mkdtempSync(join(tmpdir(), "switchyard-agent-config-"));
    try {
      const rex = {
        endpoint: "ssh://test@agent.test/run/rex.sock",
        session: "session:11111111-1111-1111-1111-111111111111",
        executable: "/opt/rex",
        node: "/opt/node",
        executor: "/opt/executor",
        stateDirectory: "/var/agent",
        ...(app ? { githubAuth: "installation" } : {}),
      };
      const review = { provider: "codex", model: "review-model", reasoningEffort: "xhigh" };
      const adjudicate = { provider: "claude-code", reasoningEffort: "max" };
      const implement = { provider: "codex", model: "implementation-model" };
      const base = { workingDirectory: "/repo" };
      const agents = Object.fromEntries(
        Object.entries({ review, adjudicate, implement }).map(([name, settings]) => [
          name,
          { ...base, ...settings, placement: "rex", rex },
        ]),
      );
      writeFileSync(join(dir, "agents.json"), JSON.stringify({ agents }));
      const repository = "test/repo";
      const config = join(dir, "config.json");
      const settings = {
        agentsFile: "agents.json",
        ...(app ? { githubAppBot: { id: 123, login: "fixture[bot]" } } : {}),
        repositories: [{ repository, installationId: 1 }],
        requiredChecks: { [repository]: ["ci"] },
        prWorkflows: {
          [repository]: {
            reviewer: { agent: "review", githubUserId: app ? 123 : 1 },
            adjudicator: { agent: "adjudicate", githubUserId: app ? 123 : 2 },
            implementer: { agent: "implement", githubUserId: app ? 123 : 3 },
            checkApps: { ci: 1 },
          },
        },
      };
      writeFileSync(config, JSON.stringify(settings));
      const roles = loadConfig(config).workflows.get(repository)!;
      expect(roles.reviewer.agent.context).toEqual({ ...base, ...review });
      expect(roles.adjudicator.agent.context).toEqual({ ...base, ...adjudicate });
      expect(roles.implementer.agent.context).toEqual({ ...base, ...implement });
      if (app) {
        expect(Object.values(roles).map(({ producerId }) => producerId)).toEqual([123, 123, 123]);
        expect(roles.implementer.agent.rex?.githubAuth).toBe("installation");
        settings.prWorkflows[repository].implementer.githubUserId = 3;
        writeFileSync(config, JSON.stringify(settings));
        expect(() => loadConfig(config)).toThrow("configured GitHub App bot user ID");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it.each([
  ["codex", "unsupported"],
  ["codex", null],
  ["codex", 1],
  ["claude-code", "minimal"],
  ["claude-code", "ultra"],
  ["claude-code", "persistent"],
  ["claude-code", ""],
])("rejects invalid %s reasoning effort %s", (provider, reasoningEffort) => {
  expect(() =>
    parseAgentContext({ provider, workingDirectory: "/repo", reasoningEffort }, false),
  ).toThrow(`Invalid reasoningEffort for ${provider}`);
});
