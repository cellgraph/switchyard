import { describe, expect, it } from "vitest";
import { lowDiskNotification, notification } from "../src/notify.ts";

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
    ["blocked", "2026-03-08T07:30:00Z", "An agent is blocked", "Mar 8, 1:30 AM CST"],
    ["plan-ready", "2026-12-03T06:00:00Z", "Plan ready for review", "Dec 3, 12:00 AM CST"],
  ] as const)("says %s at the local time, with the PR and no IDs", (event, at, title, time) => {
    expect(notification(event, at, "America/Chicago", pr)).toEqual({
      title,
      body: `${time}\ncellgraph/switchyard #56\n${pr.url}`,
      url: pr.url,
    });
  });
});

describe("lowDiskNotification", () => {
  it("says how much is free against the threshold, at the local time", () => {
    expect(
      lowDiskNotification("2026-12-05T14:00:00Z", "America/Chicago", 3.25 * 1024 ** 3, 10),
    ).toEqual({
      title: "Agent VM disk space low",
      body: "Dec 5, 8:00 AM CST\n3.3 GiB free, below 10 GiB",
    });
  });
});
