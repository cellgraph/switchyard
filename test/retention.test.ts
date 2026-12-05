import { describe, expect, it } from "vitest";
import { retentionMinutes } from "../src/sweep.ts";

const now = Date.parse("2026-12-05T12:00:00Z");
const day = 24 * 60;

describe("retentionMinutes", () => {
  it.each([
    ["no running turns", 14, [], 14 * day],
    ["a turn started an hour ago", 1, ["2026-12-05T11:00:00Z"], day],
    ["a turn running longer than the retention period", 1, ["2026-12-03T12:00:00Z"], 2 * day + 1],
    [
      "the oldest of several turns",
      1,
      ["2026-12-05T11:00:00Z", "2026-12-03T11:59:30Z", "2026-12-04T00:00:00Z"],
      2 * day + 2,
    ],
  ])("keeps what %s wrote", (_, days, started, minutes) => {
    expect(
      retentionMinutes(
        now,
        days,
        started.map((startedAt) => ({ startedAt })),
      ),
    ).toBe(minutes);
  });
});
