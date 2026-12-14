import { describe, expect, it } from "vitest";
import { maxBackToBackSweeps, serveLoop } from "../src/sweep.ts";

/** Runs `serve`'s loop over sweeps that report `changes` in turn, and records what it did. */
async function run(changes: boolean[]) {
  const steps: string[] = [];
  const done = new Error("done");
  let next = 0;
  await expect(
    serveLoop(
      async () => {
        if (next === changes.length) throw done;
        const changed = changes[next++]!;
        steps.push(changed ? "changed" : "quiet");
        return changed;
      },
      async () => steps.push("sleep"),
    ),
  ).rejects.toBe(done);
  return steps;
}

describe("serve", () => {
  it("sweeps again at once after a sweep that changed something", async () => {
    expect(await run([true, false])).toEqual(["changed", "quiet", "sleep"]);
  });

  it("sleeps after a quiet sweep", async () => {
    expect(await run([false, false])).toEqual(["quiet", "sleep", "quiet", "sleep"]);
  });

  it("sleeps after at most 5 sweeps back to back, and counts again after the sleep", async () => {
    expect(maxBackToBackSweeps).toBe(5);
    const changed = Array<boolean>(7).fill(true);
    expect(await run(changed)).toEqual([
      ...Array<string>(5).fill("changed"),
      "sleep",
      "changed",
      "changed",
    ]);
  });
});
