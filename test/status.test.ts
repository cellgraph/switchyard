import { describe, expect, it } from "vitest";
import { statusText } from "../src/status.ts";

describe("statusText", () => {
  it("shows times in the configured time zone, with its abbreviation", () => {
    const text = statusText({
      timeZone: "America/Chicago",
      rateLimit: { limit: 5000, remaining: 4900, resetAt: "2026-12-05T21:00:00Z" },
      agentDisk: { freeBytes: 20 * 1024 ** 3 },
      retentionDays: 14,
      housekeeping: {
        ranAt: "2026-07-04T02:05:00Z",
        directories: 3,
        sessionRecords: 2,
        error: null,
        failedAt: null,
        lowDiskNotifiedAt: null,
      },
      repositories: [
        {
          repository: "cellgraph/switchyard",
          sweptAt: "2026-12-05T20:15:00Z",
          error: null,
          plans: [],
          workflows: [],
        },
      ],
    });
    expect(text).toContain("requests left until Dec 5, 3:00 PM CST");
    expect(text).toContain("Jul 3, 9:05 PM CDT removed 3 turn directories");
    expect(text).toContain("cellgraph/switchyard: swept Dec 5, 2:15 PM CST");
  });
});
