import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// No configuration, database or credentials: a config path that doesn't exist and an empty home.
const empty = mkdtempSync(join(tmpdir(), "switchyard-cli-"));
afterAll(() => rmSync(empty, { recursive: true, force: true }));
const run = (...args: string[]) =>
  execFileSync(process.execPath, ["src/main.ts", ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: empty, SWITCHYARD_CONFIG: join(empty, "missing.json") },
  });

describe("guide and help", () => {
  it("prints the guide file without configuration", () => {
    expect(run("guide")).toBe(readFileSync("docs/guide.md", "utf8"));
  });

  it("points help to the guide, and the guide covers every command help lists", () => {
    const help = run("help");
    expect(help).toContain("switchyard guide");
    const commands = [...help.matchAll(/^ {2}([a-z]+(?: [a-z]+)?)(?: |$)/gm)].map((m) => m[1]);
    expect(commands).toEqual(
      expect.arrayContaining(["guide", "help", "status", "resume", "plan start", "plan stop"]),
    );
    const guide = run("guide");
    for (const command of commands) expect(guide).toContain(`### \`switchyard ${command}`);
  });
});

describe("notify", () => {
  // A local endpoint in place of the channel's integration, answering as the Telegram Bot API does.
  async function notify(status: number, answer: string) {
    const received: unknown[] = [];
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        received.push({ path: request.url, body: JSON.parse(body) });
        response.writeHead(status, { "content-type": "application/json" }).end(answer);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const config = join(empty, "config.json");
    writeFileSync(
      config,
      JSON.stringify({
        githubApiUrl: "https://github.example",
        repositories: [],
        sweepIntervalSeconds: 60,
        databasePath: join(empty, "switchyard.db"),
        environments: { vm: { rexServer: "ssh://user@engineer" } },
        engineerLogin: "engineer[bot]",
        operatorLogin: "octo-op",
        timeZone: "America/Chicago",
        engineers: { haiku: { provider: "claude", model: "haiku", environment: "vm" } },
        reviewer: "haiku",
        implementer: "haiku",
        notifications: { channel: "telegram", url: `http://127.0.0.1:${port}/bot`, chatId: 42 },
      }),
    );
    try {
      const result = await promisify(execFile)(process.execPath, ["src/main.ts", "notify"], {
        encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: empty, SWITCHYARD_CONFIG: config },
      }).then(
        ({ stdout }) => ({ code: 0, stdout, stderr: "" }),
        (error: { code: number; stdout: string; stderr: string }) => error,
      );
      return { ...result, received };
    } finally {
      server.close();
    }
  }

  it("sends a test notification through the configured channel", async () => {
    const { code, stdout, received } = await notify(200, '{"ok":true}');
    expect(code).toBe(0);
    expect(stdout).toContain("Sent a test notification through telegram.");
    expect(received).toEqual([
      {
        path: "/bot/sendMessage",
        body: { chat_id: 42, text: expect.stringMatching(/^Test notification\n/) },
      },
    ]);
  });

  it("fails with the channel's error when delivery fails", async () => {
    const answer = '{"ok":false,"error_code":400,"description":"Bad Request: chat not found"}';
    const { code, stderr } = await notify(400, answer);
    expect(code).toBe(1);
    expect(stderr).toContain(`telegram notification returned 400: ${answer}`);
  });
});
