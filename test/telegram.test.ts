import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkflowStore } from "../src/store.ts";
import {
  deliverNext,
  runDelivery,
  telegramFromEnvironment,
  telegramSender,
} from "../src/telegram.ts";

const token = "12345:synthetic-private-token";
const repository = "owner/repo";
const head = "a".repeat(40);
const observation = "2026-11-30T00:00:00.000Z";
const epoch = Date.parse(observation);
let directory: string;
let path: string;
let store: WorkflowStore;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "switchyard-telegram-"));
  path = join(directory, "db.sqlite");
  store = new WorkflowStore(path);
});

afterEach(() => {
  store.close();
  rmSync(directory, { force: true, recursive: true });
});

function enqueue(pullRequest = 7) {
  store.notifications().enqueue(
    "pr_attention",
    "fixture",
    pullRequest,
    {
      repository,
      pullRequest,
      headSha: head,
      reason: `untrusted ${token}`,
      action: "raw",
      references: [`https://api.telegram.org/bot${token}/sendMessage`],
    },
    observation,
  );
}

it("requires confirmed success and classifies sanitized response and transport failures", async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ ok: true, result: { message_id: 123 } }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: false, description: token }, { status: 403 }))
    .mockResolvedValueOnce(new Response(token, { status: 503 }))
    .mockRejectedValueOnce(new Error(`https://api.telegram.org/bot${token}/sendMessage`));
  const send = telegramSender(token, "-12", request);
  expect(await send("Observation")).toEqual({ messageId: 123 });
  expect(await send("Observation")).toEqual({ failure: "invalid_response", retry: true });
  expect(await send("Observation")).toEqual({ failure: "rejected", retry: false });
  expect(await send("Observation")).toEqual({ failure: "server", retry: true });
  expect(await send("Observation")).toEqual({ failure: "transport", retry: true });
  const [, options] = request.mock.calls[0]!;
  expect(JSON.parse(String(options?.body))).toEqual({
    chat_id: -12,
    text: "Observation",
    link_preview_options: { is_disabled: true },
  });
  expect(options?.redirect).toBe("error");

  const timeout = telegramSender(
    token,
    "-12",
    async (_url, options) =>
      new Promise<Response>((_resolve, reject) =>
        options!.signal!.addEventListener("abort", () => reject(new Error(token))),
      ),
    5,
  );
  expect(await timeout("Observation")).toEqual({ failure: "timeout", retry: true });
});

it("honors a Telegram delay past the local cap across a restart and records the receipt", async () => {
  enqueue();
  enqueue(8);
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ ok: false, parameters: { retry_after: 3600 } }, { status: 429 }),
    )
    .mockResolvedValueOnce(Response.json({ ok: true, result: { message_id: 32 } }))
    .mockResolvedValueOnce(Response.json({ ok: true, result: { message_id: 33 } }));
  const send = telegramSender(token, "-12", request);
  expect(await deliverNext(store.notifications(), send, () => epoch)).toBe(true);
  store.close();
  store = new WorkflowStore(path);
  const retryAt = epoch + 3_600_000;
  expect(store.notifications().deliveryStatus().latestError).toMatchObject({
    id: 1,
    failure: "throttled",
    attempts: 1,
    retryAt,
    failedAt: null,
  });
  expect(await deliverNext(store.notifications(), send, () => retryAt - 2)).toBe(true);
  expect(store.notifications().deliveryStatus().lastDelivery).toMatchObject({ id: 2 });
  expect(await deliverNext(store.notifications(), send, () => retryAt - 1)).toBe(false);
  expect(await deliverNext(store.notifications(), send, () => retryAt)).toBe(true);
  expect(store.notifications().deliveryStatus().lastDelivery).toEqual({
    id: 1,
    messageId: 33,
    deliveredAt: new Date(retryAt).toISOString(),
  });
  const text = String(JSON.parse(String(request.mock.calls[2]?.[1]?.body)).text);
  expect(text).toContain(observation);
  expect(text).toContain("event #1");
  expect(text).toContain(head);
  expect(text).toContain("workflow inspect owner/repo#7");
  expect(text).not.toContain(token);
  expect(text).not.toContain("untrusted");
});

it("continues past malformed data and renders the recorded action after the source resolves", async () => {
  enqueue(6);
  using raw = new DatabaseSync(path);
  const id = "owner/repo#7";
  store.createWorkflow({
    id,
    identity: { repository, pullRequest: 7 },
    state: "awaiting_review",
    headSha: head,
    githubStatus: "eligible",
    requiredChecks: [],
    checks: [],
    escalationReason: null,
  });
  const pr = store.prWorkflows();
  const action = "Authorize additional execution slots and resume when appropriate.";
  pr.pause(
    { workflow: store.getWorkflow(id)!, version: pr.version(id) },
    {
      reason: "Operator choice",
      action,
      references: [],
    },
  );
  const event = store.notifications().pending()[1]!;
  raw.exec("UPDATE notification_outbox SET payload='invalid' WHERE id=1");
  pr.operate(id, { kind: "resume", reason: "Resolved" });
  store.transition(id, { type: "head_changed", sha: "b".repeat(40) });

  const send = vi.fn<ReturnType<typeof telegramSender>>().mockResolvedValue({ messageId: 12 });
  const outbox = store.notifications();
  expect(await deliverNext(outbox, send)).toBe(true);
  expect(send).not.toHaveBeenCalled();
  expect(await deliverNext(outbox, send)).toBe(true);
  expect(await deliverNext(outbox, send)).toBe(false);
  expect(outbox.deliveryStatus().latestError).toMatchObject({ failure: "malformed_event" });
  expect(send.mock.lastCall?.[0]).toContain(event.createdAt);
  expect(send.mock.lastCall?.[0]).toContain(head);
  expect(send.mock.lastCall?.[0]).toContain(action);
  expect(send.mock.lastCall?.[0]).toContain("workflow inspect owner/repo#7");
});

it("backs off transient failures and repeats if the sender stops before recording acceptance", async () => {
  enqueue();
  const send = vi
    .fn<ReturnType<typeof telegramSender>>()
    .mockResolvedValueOnce({ failure: "transport", retry: true })
    .mockResolvedValueOnce({ messageId: 9 })
    .mockResolvedValueOnce({ messageId: 10 });
  const outbox = store.notifications();
  await deliverNext(outbox, send, () => epoch);
  expect(outbox.deliveryStatus().latestError).toMatchObject({
    retryAt: epoch + 5_000,
    attempts: 1,
  });
  const crash = {
    ...outbox,
    delivered: () => {
      throw new Error("Crash after acceptance");
    },
  };
  await expect(deliverNext(crash, send, () => epoch + 5_000)).rejects.toThrow("Crash");
  store.close();
  store = new WorkflowStore(path);
  await deliverNext(store.notifications(), send, () => epoch + 5_001);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[2]);
  expect(store.notifications().deliveryStatus().lastDelivery).toMatchObject({
    id: 1,
    messageId: 10,
  });
});

it("caps backoff, counts attempts through restart, and makes failure terminal", async () => {
  enqueue();
  const send = vi
    .fn<ReturnType<typeof telegramSender>>()
    .mockResolvedValue({ failure: "server", retry: true });
  let now = epoch;
  for (let attempt = 0; attempt < 9; attempt++) {
    expect(await deliverNext(store.notifications(), send, () => now)).toBe(true);
    const next = Math.min(1_800_000, 5000 * 2 ** attempt);
    expect(store.notifications().deliveryStatus().latestError).toMatchObject({
      retryAt: now + next,
    });
    now += next;
  }
  store.close();
  store = new WorkflowStore(path);
  await deliverNext(store.notifications(), send, () => now);
  expect(store.notifications().deliveryStatus().latestError).toMatchObject({
    attempts: 10,
    failure: "exhausted",
    retryAt: null,
    failedAt: new Date(now).toISOString(),
  });
  expect(await deliverNext(store.notifications(), send, () => now)).toBe(false);
  expect(send).toHaveBeenCalledTimes(10);

  enqueue(8);
  enqueue(9);
  send
    .mockResolvedValueOnce({ failure: "rejected", retry: false })
    .mockResolvedValueOnce({ messageId: 12 });
  expect(await deliverNext(store.notifications(), send, () => now, 2)).toBe(true);
  expect(await deliverNext(store.notifications(), send, () => now, 2)).toBe(true);
  expect(store.notifications().deliveryStatus()).toMatchObject({
    failed: 2,
    lastDelivery: { id: 3 },
  });
});

it.each([false, true])(
  "stops admission and drains within the deadline (forced: %s)",
  async (forced) => {
    enqueue();
    enqueue(8);
    const stopped = new AbortController();
    const deadline = new AbortController();
    const response = Promise.withResolvers<{ messageId: number }>();
    const send = vi.fn<ReturnType<typeof telegramSender>>().mockReturnValueOnce(response.promise);
    const running = runDelivery(
      store.notifications(),
      { send, maxAttempts: 10 },
      stopped.signal,
      deadline.signal,
    );
    expect(send).toHaveBeenCalledTimes(1);
    stopped.abort();
    if (forced) deadline.abort();
    response.resolve({ messageId: 14 });
    await running;
    expect(send).toHaveBeenCalledTimes(1);
    expect(store.notifications().deliveryStatus().lastDelivery).toEqual(
      forced ? null : expect.objectContaining({ id: 1 }),
    );
    store.close();
    store = new WorkflowStore(path);
    expect(store.notifications().next(Date.now())).toMatchObject(
      forced ? { id: 1, attempts: 1 } : { id: 2 },
    );
  },
);

it("strips delivery credentials from the controller's inherited agent environment", () => {
  const log = vi.fn();
  for (const [chat, enabled, limit] of [
    ["-12", "1", "2"],
    ["bad", "1", "2"],
    ["-12", "0", "2"],
    ["-12", "1", "0"],
  ]) {
    const env = {
      TELEGRAM_BOT_TOKEN: token,
      TELEGRAM_CHAT_ID: chat,
      SWITCHYARD_TELEGRAM_ENABLED: enabled,
      SWITCHYARD_TELEGRAM_MAX_ATTEMPTS: limit,
    };
    const delivery = telegramFromEnvironment(env, log);
    expect(delivery?.maxAttempts).toBe(
      chat === "-12" && enabled === "1" && limit === "2" ? 2 : undefined,
    );
    expect(JSON.stringify(env)).not.toContain(token);
    expect(env).not.toHaveProperty("TELEGRAM_CHAT_ID");
  }
  expect(JSON.stringify(log.mock.calls)).not.toContain(token);
});
