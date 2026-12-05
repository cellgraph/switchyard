import type { Pause } from "./decide.ts";

export type Event = Pause | "plan-ready";

const headlines: Record<Event, string> = {
  escalated: "A finding needs your decision",
  allowance: "Review and revision allowance used up",
  retries: "Retries used up",
  blocked: "An agent is blocked",
  "plan-ready": "Plan ready for review",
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

/** Tells the operator the agent VM's free disk is below the configured threshold. */
export function lowDiskNotification(
  at: string,
  timeZone: string,
  freeBytes: number,
  minFreeDiskGiB: number,
): Notification {
  return {
    title: "Agent VM disk space low",
    body: `${localTime(at, timeZone)}\n${(freeBytes / 1024 ** 3).toFixed(1)} GiB free, below ${minFreeDiskGiB} GiB`,
  };
}

function localTime(at: string, timeZone: string) {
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

/** Sends a push notification through the exe.dev notify integration. */
export async function send(notifyUrl: string, message: Notification) {
  const response = await fetch(notifyUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(
      `Notification returned ${response.status}: ${(await response.text()).slice(0, 200)}`,
    );
  }
}
