import { setImmediate as yieldToController, setTimeout as sleep } from "node:timers/promises";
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
  return async (text: string, deadline?: AbortSignal): Promise<Delivery> => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = deadline ? AbortSignal.any([timeout, deadline]) : timeout;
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

// Historical events can contain arbitrary action text. Only controller-authored guidance is sent.
const safeActions = new Set([
  "Inspect the exact head and merge in GitHub when accepted.",
  "Restore the named agent and GitHub identity before resuming.",
  "Inspect the original Rex block and result, then resume after resolving the conflict.",
  "Confirm the original Rex block or native session has stopped, then submit recovery evidence again before resuming.",
  "Inspect the original execution. If it has stopped and its publication exists, submit it with workflow direction --recover-outcome, then resume.",
  "Inspect the recorded execution and GitHub publication before resuming.",
  "Inspect all referenced reviews. Have the Reviewer reconcile its GitHub publications, then resume. If appropriate, explicitly abandon the terminal assignment or replace its corroborated evidence while held.",
  "Inspect the references, submit corrected publication evidence with workflow direction --recover-outcome, and resume.",
  "Inspect the referenced GitHub publication and execution, restore corroborable evidence, and resume.",
  "Reconcile the published replies, then resume.",
  "Record direction for the Adjudicator, then resume.",
  "Record the missing finding context and request replacement of the incomplete review evidence.",
  "Authorize additional execution slots and resume when appropriate.",
  "Inspect the competing PRs. Close any open superseded PR without merging before resuming, or stop the plan if it was merged.",
  "Inspect the REST and GraphQL merge evidence, then resume.",
  "Check repository and App access, then resume.",
  "Restore the recorded PR's branch, base and repository, then resume.",
  "Refresh the recorded PR and inspect the merged head before resuming.",
  "Inspect the original plan execution and resume after resolving it.",
  "Inspect the original PR workflow execution and resume after resolving it.",
  "Reopen the associated PR and resume, or stop the plan.",
  "Restore PR coordination in the controller configuration, then resume.",
  "Inspect the assignment and candidate PRs, then record an unambiguous association and resume.",
  "Inspect the original PR, exact head and published commit, then resume with corroborable evidence.",
  "Inspect correlated Rex evidence. Restore the result or record a verified PR association after Rex confirms exit, then resume.",
  "Inspect the candidate PRs and record the verified association before resuming.",
  "Record direction and explicitly authorize another assignment, or recover the original publication.",
  "Resolve the launch problem and explicitly authorize another assignment.",
  "Inspect the reserved assignment and PR.",
  "Restore the Phase D Implementer configuration and resume.",
  "Restore the named Implementer and GitHub identity and resume.",
]);

function identifier(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)
    ? value
    : undefined;
}

function message(event: { id: number; kind: string; payload: string; createdAt: string }) {
  const payload = JSON.parse(event.payload) as Record<string, unknown>;
  const observed = new Date(event.createdAt).toISOString();
  const prefix = `Observed ${observed} (event #${event.id})`;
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
  const action =
    typeof payload.action === "string" && safeActions.has(payload.action)
      ? payload.action
      : event.kind.endsWith("_attention")
        ? "Inspect the recorded attention and determine operator action."
        : null;
  return [prefix, `${label}.`, context, action, `Inspect: switchyard ${inspect}`]
    .filter(Boolean)
    .join("\n");
}

export const defaultTelegramAttempts = 10;

export type TelegramDelivery = {
  send: ReturnType<typeof telegramSender>;
  maxAttempts: number;
};

export function telegramFromEnvironment(
  env: NodeJS.ProcessEnv,
  reportError: (message: string) => void,
): TelegramDelivery | undefined {
  const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chatId } = env;
  // The controller's local agents and subprocesses inherit its environment.
  delete env.TELEGRAM_BOT_TOKEN;
  delete env.TELEGRAM_CHAT_ID;
  if (env.SWITCHYARD_TELEGRAM_ENABLED === "0" || (!token && !chatId)) return undefined;
  try {
    const rawLimit = env.SWITCHYARD_TELEGRAM_MAX_ATTEMPTS;
    const maxAttempts = rawLimit === undefined ? defaultTelegramAttempts : Number(rawLimit);
    if (
      !token ||
      !chatId ||
      !positiveInteger(maxAttempts) ||
      (rawLimit !== undefined && !/^\d+$/.test(rawLimit)) ||
      ![undefined, "1"].includes(env.SWITCHYARD_TELEGRAM_ENABLED)
    )
      throw new Error("Invalid Telegram settings.");
    return { send: telegramSender(token, chatId), maxAttempts };
  } catch {
    reportError("Invalid Telegram configuration. Delivery disabled.");
    return undefined;
  }
}

export async function deliverNext(
  outbox: ReturnType<WorkflowStore["notifications"]>,
  send: TelegramDelivery["send"],
  now = Date.now,
  maxAttempts = defaultTelegramAttempts,
  deadline?: AbortSignal,
) {
  if (deadline?.aborted) return false;
  const event = outbox.next(now());
  if (!event) return false;
  const recordFailure = (failure: DeliveryFailure, retryAt: number | null, at: string) => {
    if (!outbox.fail(event.id, failure, retryAt, at)) throw new Error("Delivery state changed.");
  };
  if (event.attempts >= maxAttempts) {
    recordFailure("exhausted", null, new Date(now()).toISOString());
    return true;
  }
  let text: string;
  try {
    text = message(event);
  } catch {
    recordFailure("malformed_event", null, new Date(now()).toISOString());
    return true;
  }
  // Count admission so crashes cannot bypass the attempt limit.
  outbox.beginAttempt(event.id);
  const result = await send(text, deadline);
  // Forced shutdown discards the in-flight result just as a process crash would.
  if (deadline?.aborted) return false;
  const finished = now();
  const at = new Date(finished).toISOString();
  if ("messageId" in result) {
    if (!outbox.delivered(event.id, result.messageId, at))
      throw new Error("Delivery state changed during send.");
  } else if (result.retry && event.attempts + 1 < maxAttempts) {
    const delay = Math.min(1_800_000, 5_000 * 2 ** Math.min(event.attempts, 9));
    const retryAt = Math.min(8.64e15, finished + Math.max(delay, (result.retryAfter ?? 0) * 1000));
    recordFailure(result.failure, retryAt, at);
  } else {
    recordFailure(result.retry ? "exhausted" : result.failure, null, at);
  }
  return true;
}

export async function runDelivery(
  outbox: ReturnType<WorkflowStore["notifications"]>,
  delivery: TelegramDelivery,
  admission: AbortSignal,
  deadline?: AbortSignal,
) {
  const stop = deadline ? AbortSignal.any([admission, deadline]) : admission;
  while (!stop.aborted) {
    if (await deliverNext(outbox, delivery.send, Date.now, delivery.maxAttempts, deadline)) {
      await yieldToController();
      continue;
    }
    try {
      await sleep(5000, undefined, { signal: stop });
    } catch (error) {
      if (!stop.aborted) throw error;
    }
  }
}
