import { describe, expect, it } from "vitest";
import { statusText } from "../src/status.ts";

describe("statusText", () => {
  it("shows times in the configured time zone, with its abbreviation", () => {
    const text = statusText({
      release: { release: "v0.2.0", commit: "0123456789abcdef0123456789abcdef01234567" },
      pins: { rex: "1.0.1-preview.1", claudeCode: "2.1.335", codex: "0.173.0", opencode: "2.4.3" },
      engineerVersions: {
        rex: "1.0.1-preview.1",
        claudeCode: "2.1.300",
        codex: "0.173.0",
        opencode: "2.4.3",
      },
      timeZone: "America/Chicago",
      rateLimit: { limit: 5000, remaining: 4900, resetAt: "2026-12-05T21:00:00Z" },
      engineerDisk: { freeBytes: 20 * 1024 ** 3 },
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
          issues: [
            {
              number: 120,
              url: "https://github.com/cellgraph/switchyard/issues/120",
              state: "paused: blocked",
              notice: "blocked",
              notifiedAt: null,
              engineers: "reviewer luna",
              turns: [
                {
                  id: 9,
                  role: "implementer",
                  engineer: "opus",
                  reason: "issue",
                  attempt: 1,
                  state: "succeeded",
                  outcome: "blocked",
                  summary: "The issue doesn't say which API version to target.",
                  error: null,
                },
              ],
            },
          ],
          workflows: [],
        },
      ],
    });
    expect(text).toContain("requests left until Dec 5, 3:00 PM CST");
    expect(text).toContain(
      "Jul 3, 9:05 PM CDT removed 3 turn directories and 2 Codex and OpenCode sessions",
    );
    expect(text).toContain("cellgraph/switchyard: swept Dec 5, 2:15 PM CST");
    expect(text).toContain("Release: v0.2.0 at 0123456789ab");
    expect(text).toContain(
      "  issue #120: paused: blocked\n" +
        "    chosen engineers: reviewer luna\n" +
        "    last turn: opus as implementer: succeeded, blocked\n" +
        "    blocked: The issue doesn't say which API version to target.",
    );
    expect(text).toContain(
      "Engineer VM versions: Rex 1.0.1-preview.1, Claude Code 2.1.300, Codex 0.173.0, " +
        "OpenCode 2.4.3 — differ " +
        "from the release's pins: Claude Code 2.1.300 (pinned 2.1.335). Re-provision it",
    );
  });
});
