import { existsSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { senderPollMs } from "./operational-health.ts";
import { WorkflowStore } from "./store.ts";
import { deliverNext, telegramSender } from "./telegram.ts";

async function main() {
  const {
    SWITCHYARD_DB_PATH: path,
    TELEGRAM_BOT_TOKEN: token,
    TELEGRAM_CHAT_ID: chatId,
  } = process.env;
  if (!path || !existsSync(path) || !token || !chatId) {
    console.error("The sender requires an existing Switchyard database and Telegram credentials.");
    process.exitCode = 1;
    return;
  }
  const send = telegramSender(token, chatId);
  const stop = new AbortController();
  const shutdown = () => stop.abort();
  process.umask(0o077);
  const store = new WorkflowStore(path);
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  try {
    const outbox = store.notifications();
    while (!stop.signal.aborted) {
      store.recordSenderProgress(Date.now());
      if (!(await deliverNext(outbox, send))) {
        try {
          await setTimeout(senderPollMs, undefined, { signal: stop.signal });
        } catch (error) {
          if (!stop.signal.aborted) throw error;
        }
      }
    }
  } finally {
    store.close();
    process.removeListener("SIGINT", shutdown);
    process.removeListener("SIGTERM", shutdown);
  }
}

await main().catch(() => {
  // A transport or runtime exception can include the bot URL or credential values.
  console.error("The Telegram sender stopped due to a configuration, database, or runtime error.");
  process.exitCode = 1;
});
