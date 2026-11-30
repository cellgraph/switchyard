import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkflowStore } from "../src/store.ts";
import { deliverNext, telegramSender } from "../src/telegram.ts";

const token = "12345:synthetic-private-token";
const repository = "owner/repo";
const head = "a".repeat(40);
const observation = "2026-11-30T00:00:00.000Z";
const epoch = Date.parse(observation);
let directory: string;
let path: string;
let store: WorkflowStore;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "switchyard-sender-"));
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
    .mockResolvedValueOnce(Response.json({ ok: true, result: { message_id: 33 } }));
  const send = telegramSender(token, "-12", request);
  expect(await deliverNext(store.notifications(), send, () => epoch)).toBe(true);
  store.close();
  store = new WorkflowStore(path);
  const retryAt = epoch + 3_600_000;
  expect(store.notifications().deliveryStatus().failures).toEqual([
    { id: 1, failure: "throttled", attempts: 1, retryAt, failedAt: null },
  ]);
  expect(await deliverNext(store.notifications(), send, () => retryAt - 1)).toBe(false);
  expect(await deliverNext(store.notifications(), send, () => retryAt)).toBe(true);
  expect(store.notifications().deliveryStatus().lastDelivery).toEqual({
    id: 1,
    messageId: 33,
    deliveredAt: new Date(retryAt).toISOString(),
  });
  const text = String(JSON.parse(String(request.mock.calls[1]?.[1]?.body)).text);
  expect(text).toContain(observation);
  expect(text).toContain("event #1");
  expect(text).toContain(head);
  expect(text).toContain("workflow inspect owner/repo#7");
  expect(text).not.toContain(token);
  expect(text).not.toContain("untrusted");
  expect(store.notifications().requeue(1)).toBe(false);
  expect(store.notifications().requeue(2)).toBe(false);
});

it("continues past malformed data and requeues a failed event after the source resolves", async () => {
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
  pr.pause(
    { workflow: store.getWorkflow(id)!, version: pr.version(id) },
    {
      reason: "Operator choice",
      action: "Decide",
      references: [],
    },
  );
  const event = store.notifications().pending()[1]!;
  raw.exec("UPDATE notification_outbox SET payload='invalid' WHERE id=1");
  pr.operate(id, { kind: "resume", reason: "Resolved" });
  store.transition(id, { type: "head_changed", sha: "b".repeat(40) });

  const send = vi
    .fn<ReturnType<typeof telegramSender>>()
    .mockResolvedValueOnce({ failure: "rejected", retry: false })
    .mockResolvedValueOnce({ messageId: 12 });
  const outbox = store.notifications();
  expect(await deliverNext(outbox, send)).toBe(true);
  expect(send).not.toHaveBeenCalled();
  expect(await deliverNext(outbox, send)).toBe(true);
  expect(await deliverNext(outbox, send)).toBe(false);
  expect(outbox.deliveryStatus().failures.map(({ failure }) => failure)).toEqual([
    "malformed_event",
    "rejected",
  ]);
  expect(outbox.requeue(event.id)).toBe(true);
  expect(outbox.requeue(event.id)).toBe(false);
  expect(await deliverNext(outbox, send)).toBe(true);
  expect(send.mock.lastCall?.[0]).toContain(event.createdAt);
  expect(send.mock.lastCall?.[0]).toContain(head);
  expect(outbox.requeue(event.id)).toBe(false);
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
  expect(outbox.deliveryStatus().failures[0]).toMatchObject({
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
