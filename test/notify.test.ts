import { describe, expect, it } from "vitest";
import { comment, lowDiskNotification, notification, post } from "../src/notify.ts";

const pr = {
  repository: "cellgraph/switchyard",
  name: "#56",
  url: "https://github.com/cellgraph/switchyard/pull/56",
};

describe("notification", () => {
  it.each([
    ["escalated", "2026-11-30T17:48:00Z", "A finding needs your decision", "Nov 30, 11:48 AM CST"],
    [
      "allowance",
      "2026-07-04T02:05:00Z",
      "Review and revision allowance used up",
      "Jul 3, 9:05 PM CDT",
    ],
    ["retries", "2026-03-08T08:30:00Z", "Retries used up", "Mar 8, 3:30 AM CDT"],
    ["blocked", "2026-03-08T07:30:00Z", "An engineer is blocked", "Mar 8, 1:30 AM CST"],
    ["plan-ready", "2026-12-03T06:00:00Z", "Plan ready for review", "Dec 3, 12:00 AM CST"],
    ["ready", "2026-12-05T20:15:00Z", "Ready to merge", "Dec 5, 2:15 PM CST"],
  ] as const)("says %s at the local time, with the PR and no IDs", (event, at, title, time) => {
    expect(notification(event, at, "America/Chicago", pr)).toEqual({
      title,
      body: `${time}\ncellgraph/switchyard #56\n${pr.url}`,
      url: pr.url,
    });
  });
});

describe("comment", () => {
  const resume = "`switchyard resume cellgraph/switchyard#56`";
  it.each([
    ["escalated", "A finding needs your decision.", resume],
    ["allowance", "Review and revision allowance used up.", resume],
    ["retries", "Retries used up.", resume],
    ["blocked", "An engineer is blocked.", resume],
    ["plan-ready", "Plan ready for review.", "merge this PR"],
    ["ready", "Ready to merge.", "merge it"],
  ] as const)(
    "mentions the operator about %s and says what the PR needs",
    (event, headline, need) => {
      const body = comment(event, "octo-op", { repository: "cellgraph/switchyard", number: 56 });
      expect(body.startsWith(`@octo-op ${headline} `)).toBe(true);
      expect(body).toContain(need);
    },
  );

  it("quotes a blocked engineer's reason", () => {
    const body = comment(
      "blocked",
      "octo-op",
      { repository: "cellgraph/switchyard", number: 56 },
      "The branch requires signed commits.\nI can't sign.",
    );
    expect(body).toContain(
      "can't go on:\n\n> The branch requires signed commits.\n> I can't sign.\n\nResolve",
    );
  });
});

describe("lowDiskNotification", () => {
  it("names the environment and says how much is free against its threshold, at the local time", () => {
    expect(
      lowDiskNotification("2026-12-05T14:00:00Z", "America/Chicago", "fast", 3.25 * 1024 ** 3, 10),
    ).toEqual({
      title: "Environment fast disk space low",
      body: "Dec 5, 8:00 AM CST\n3.3 GiB free, below 10 GiB",
    });
  });
});

describe("post", () => {
  const message = notification("blocked", "2026-12-05T20:15:00Z", "America/Chicago", {
    repository: "cellgraph/switchyard",
    name: "docs/plans/012-a&b.md",
    url: "https://github.com/cellgraph/switchyard/blob/main/docs/plans/012-a&b.md",
  });
  const lines = [
    "Dec 5, 2:15 PM CST",
    "cellgraph/switchyard docs/plans/012-a&b.md",
    "https://github.com/cellgraph/switchyard/blob/main/docs/plans/012-a&b.md",
  ];

  it.each([
    [
      "exe posts the notification as it is",
      { channel: "exe", url: "https://notify.example/" },
      { url: "https://notify.example/", body: message },
    ],
    [
      "telegram sends the text to the chat",
      { channel: "telegram", url: "https://telegram.example/bot", chatId: -100123 },
      {
        url: "https://telegram.example/bot/sendMessage",
        body: { chat_id: -100123, text: ["An engineer is blocked", ...lines].join("\n") },
      },
    ],
    [
      "slack posts a webhook message with a bold headline and escaped text",
      { channel: "slack", url: "https://slack.example/" },
      {
        url: "https://slack.example/",
        body: {
          text: ["*An engineer is blocked*", ...lines].join("\n").replace(/&/g, "&amp;"),
        },
      },
    ],
  ] as const)("%s, with the headline, time, subject and link", (_, settings, expected) => {
    expect(post(settings, message)).toEqual(expected);
  });
});
