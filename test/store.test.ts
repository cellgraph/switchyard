import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store } from "../src/store.ts";

describe("turns", () => {
  it("record the engineer that ran them", () => {
    const store = new Store(join(mkdtempSync(join(tmpdir(), "switchyard-store-")), "db.sqlite"));
    store.startTurn({
      repository: "cellgraph/switchyard",
      number: 7,
      plan: null,
      increment: null,
      role: "reviewer",
      engineer: "luna",
      reason: "review",
      attempt: 1,
      headSha: "abc123",
      startedAt: "2026-12-20T00:00:00Z",
      deadline: "2026-12-20T00:45:00Z",
    });
    expect(store.runningTurns().map(({ role, engineer }) => ({ role, engineer }))).toEqual([
      { role: "reviewer", engineer: "luna" },
    ]);
  });
});
