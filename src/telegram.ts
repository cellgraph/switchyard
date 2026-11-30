import { commitSha, positiveInteger, repositoryName } from "./github-data.ts";
import type { DeliveryFailure } from "./notification-store.ts";
import type { WorkflowStore } from "./store.ts";

type Delivery =
  { messageId: number } | { failure: DeliveryFailure; retry: boolean; retryAfter?: number };

export function telegramSender(token: string, chatId: string, request = fetch, timeoutMs = 10_000) {
  const destination = /^-?\d+$/.test(chatId) ? Number(chatId) : chatId;
  if (
    !/^\d+:[\w-]+$/.test(token) ||
    !(typeof destination === "number"
      ? Number.isSafeInteger(destination) && destination !== 0
      : /^@[\w]+$/.test(destination))
  ) {
    throw new Error("Invalid Telegram sender configuration.");
  }
  return async (text: string): Promise<Delivery> => {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const response = await request(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: destination,
          text,
          link_preview_options: { is_disabled: true },
        }),
        signal,
      });
      if (response.status >= 500) {
        await response.body?.cancel();
        return { failure: "server", retry: true };
      }
      const body = (await response.json().catch((error: unknown) => {
        if (signal.aborted || !(error instanceof SyntaxError)) throw error;
        return null;
      })) as {
        ok?: boolean;
        error_code?: number;
        parameters?: { retry_after?: number };
        result?: { message_id?: number };
      } | null;
      if (response.status === 429 || body?.error_code === 429) {
        const retryAfter = body?.parameters?.retry_after;
        return {
          failure: "throttled",
          retry: true,
          retryAfter: positiveInteger(retryAfter) ? retryAfter : 0,
        };
      }
      if (response.status >= 400 || body?.ok === false)
        return { failure: "rejected", retry: false };
      const messageId = body?.result?.message_id;
      if (response.ok && body?.ok === true && positiveInteger(messageId)) return { messageId };
      return { failure: "invalid_response", retry: true };
    } catch {
      return signal.aborted
        ? { failure: "timeout", retry: true }
        : { failure: "transport", retry: true };
    }
  };
}

const labels: Record<string, string> = {
  pr_ready: "PR was ready for human acceptance",
  pr_attention: "PR required operator attention",
  plan_attention: "Plan required operator attention",
  plan_completed: "Plan completed",
};

function identifier(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)
    ? value
    : undefined;
}

function message(event: { id: number; kind: string; payload: string; createdAt: string }) {
  const payload = JSON.parse(event.payload) as Record<string, unknown>;
  const observed = new Date(event.createdAt).toISOString();
  const prefix = `Observed ${observed} (event #${event.id})`;
  if (event.kind === "controller_health") {
    const detail =
      payload.condition === "stale_progress"
        ? "Controller progress was stale"
        : payload.condition === "full_sweep_unavailable"
          ? "Full reconciliation remained unavailable"
          : null;
    if (!detail) throw new Error("Invalid health event.");
    return `${prefix}\n${detail}.\nInspect: switchyard status`;
  }
  const label = Object.hasOwn(labels, event.kind) && labels[event.kind];
  const repository = repositoryName(payload.repository);
  const pr = positiveInteger(payload.pullRequest) ? payload.pullRequest : null;
  const plan = identifier(payload.planId);
  const execution = Array.isArray(payload.references)
    ? payload.references.flatMap((reference: unknown) => {
        const id =
          typeof reference === "string" && reference.startsWith("execution:")
            ? identifier(reference.slice("execution:".length))
            : undefined;
        return id ? [id] : [];
      })[0]
    : undefined;
  const head = commitSha(payload.headSha);
  const revision = commitSha(payload.planRevision);
  if (!label || !repository || (event.kind.startsWith("pr_") ? !pr || !head : !plan || !revision))
    throw new Error("Invalid workflow event.");
  const context = [
    pr ? `${repository}#${pr}` : repository,
    head ? `head ${head}` : null,
    plan ? `plan ${plan}` : null,
    revision ? `revision ${revision}` : null,
    positiveInteger(payload.increment) ? `increment ${payload.increment}` : null,
    execution ? `execution ${execution}` : null,
    ...(["assignmentId", "prAssignmentId"] as const).flatMap((key) => {
      const id = identifier(payload[key]);
      return id ? [`assignment ${id}`] : [];
    }),
  ]
    .filter(Boolean)
    .join(", ");
  const inspect = event.kind.startsWith("pr_")
    ? `workflow inspect ${repository}#${pr}`
    : `plan inspect ${plan}`;
  return `${prefix}\n${label}.\n${context}\nInspect: switchyard ${inspect}`;
}

export async function deliverNext(
  outbox: ReturnType<WorkflowStore["notifications"]>,
  send: (text: string) => Promise<Delivery>,
  now = Date.now,
) {
  const event = outbox.next(now());
  if (!event) return false;
  outbox.beginAttempt(event.id);
  let text: string;
  try {
    text = message(event);
  } catch {
    outbox.fail(event.id, "malformed_event", null, new Date(now()).toISOString());
    return true;
  }
  // The send has no SQLite transaction around it. A crash before the receipt can repeat it.
  const result = await send(text);
  const finished = now();
  const at = new Date(finished).toISOString();
  const delay = Math.min(900_000, 5_000 * 2 ** Math.min(event.attempts, 8));
  const recorded =
    "messageId" in result
      ? outbox.delivered(event.id, result.messageId, at)
      : outbox.fail(
          event.id,
          result.failure,
          result.retry ? finished + Math.max(delay, (result.retryAfter ?? 0) * 1000) : null,
          at,
        );
  if (!recorded) throw new Error("Delivery state changed during send.");
  return true;
}
