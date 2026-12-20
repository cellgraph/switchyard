import type { Pause } from "./decide.ts";

/** Something the operator is told about: a pause, a plan PR opened, or an opt-in PR ready to merge. */
export type Event = Pause | "plan-ready" | "ready";

const headlines: Record<Event, string> = {
  escalated: "A finding needs your decision",
  allowance: "Review and revision allowance used up",
  retries: "Retries used up",
  blocked: "An engineer is blocked",
  "plan-ready": "Plan ready for review",
  ready: "Ready to merge",
};

/** What a PR needs from the operator after each event. `resume` is the command that continues it. */
const needs: Record<Event, (resume: string, reason: string | null) => string> = {
  escalated: (resume) =>
    `The Implementer escalated a review finding instead of fixing it. Decide it here, then run \`${resume}\`.`,
  allowance: (resume) =>
    `Review and revision stopped before a clean review with no failed checks. Check the latest review and the checks on its head, decide how to go on, then run \`${resume}\` to continue with fresh counts.`,
  retries: (resume) =>
    `An engineer turn failed on every attempt. Check the error in \`switchyard status\`, fix its cause, then run \`${resume}\`.`,
  blocked: (resume, reason) =>
    `An engineer reported it can't go on${reason ? `:\n\n> ${reason.replace(/\n/g, "\n> ")}\n\n` : ". "}Resolve what blocks it, then run \`${resume}\`.`,
  "plan-ready": () =>
    "Every increment merged into the plan branch after a clean review. Review and test the plan, and merge this PR when you're satisfied. Switchyard never merges it.",
  ready: () =>
    "The engineer review of its head is clean and no check on it failed. Review it and merge it when you're satisfied.",
};

export type Notification = { title: string; body: string; url?: string };

/**
 * What the operator sees: when, what happened, and which PR or plan. No IDs or SHAs. (#57)
 * `name` is `#N` for a PR, or the plan's path when it has no PR.
 */
export function notification(
  event: Event,
  at: string,
  timeZone: string,
  subject: { repository: string; name: string; url: string },
): Notification {
  return {
    title: headlines[event],
    body: `${localTime(at, timeZone)}\n${subject.repository} ${subject.name}\n${subject.url}`,
    url: subject.url,
  };
}

/**
 * The comment that puts a PR in the operator's GitHub notifications: it mentions them and says
 * what the PR needs from them. `reason` is the last engineer turn's summary, which says why it's blocked.
 */
export function comment(
  event: Event,
  operatorLogin: string,
  pr: { repository: string; number: number },
  reason: string | null = null,
): string {
  const resume = `switchyard resume ${pr.repository}#${pr.number}`;
  return `@${operatorLogin} ${headlines[event]}. ${needs[event](resume, reason)}`;
}

/** Tells the operator an environment's free disk is below its threshold. */
export function lowDiskNotification(
  at: string,
  timeZone: string,
  environment: string,
  freeBytes: number,
  minFreeDiskGiB: number,
): Notification {
  return {
    title: `Environment ${environment} disk space low`,
    body: `${localTime(at, timeZone)}\n${(freeBytes / 1024 ** 3).toFixed(1)} GiB free, below ${minFreeDiskGiB} GiB`,
  };
}

/** A time in the configured time zone, with its abbreviation, such as Dec 5, 8:00 AM CST. */
export function localTime(at: string, timeZone: string) {
  return (
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    })
      .format(new Date(at))
      // en-US separates the date and time with a comma and uses a narrow space before AM/PM.
      .replace(/ /g, " ")
  );
}

/**
 * Where direct notifications go. Each URL points at an integration that holds the channel's
 * secret and adds it to the request, so the configuration holds none. (ADR-0010)
 */
export type NotificationChannel =
  | { channel: "exe"; url: string }
  /** `url` is the Bot API base with the bot's token, or an integration that adds the token. */
  | { channel: "telegram"; url: string; chatId: string | number }
  /** `url` posts to a Slack incoming webhook. */
  | { channel: "slack"; url: string };

type Post = { url: string; body: unknown };

/** How each channel posts a notification. Adding a channel means adding an entry here. */
const channels: {
  [Name in NotificationChannel["channel"]]: (
    settings: Extract<NotificationChannel, { channel: Name }>,
    message: Notification,
  ) => Post;
} = {
  exe: ({ url }, message) => ({ url, body: message }),
  telegram: ({ url, chatId }, { title, body }) => ({
    url: `${url}/sendMessage`,
    body: { chat_id: chatId, text: `${title}\n${body}` },
  }),
  slack: ({ url }, { title, body }) => ({
    url,
    body: { text: `*${mrkdwn(title)}*\n${mrkdwn(body)}` },
  }),
};

/** Slack reads &, < and > as markup in message text. */
const mrkdwn = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The request that sends a notification through a channel. */
export function post(settings: NotificationChannel, message: Notification): Post {
  return (channels[settings.channel] as (s: NotificationChannel, m: Notification) => Post)(
    settings,
    message,
  );
}

/** Sends a notification through a channel. A failed delivery throws with the channel's response. */
export async function send(settings: NotificationChannel, message: Notification) {
  const { url, body } = post(settings, message);
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(
      `${settings.channel} notification returned ${response.status}: ${(await response.text()).slice(0, 200)}`,
    );
  }
}

/** The message `switchyard notify` sends to check the channel. */
export function testNotification(at: string, timeZone: string): Notification {
  return {
    title: "Test notification",
    body: `${localTime(at, timeZone)}\nSwitchyard sends direct notifications here.`,
  };
}
