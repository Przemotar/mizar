// B223: the gate waits for a dist that is being rebuilt instead of refusing to start.
import { describe, expect, it } from "vitest";
import { waitForStableFile } from "../gate/dist-wait.mjs";

/** A fake clock: `sleep` moves it; `stat` reads a script of states by time. */
function world(states) {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms) => { t += ms; },
    stat: () => { let cur = null; for (const [at, v] of states) if (t >= at) cur = v; return cur; },
  };
}

describe("waitForStableFile (B223)", () => {
  it("returns at once-ish for a file that is there and still", async () => {
    const w = world([[0, "10:1"]]);
    expect(await waitForStableFile("x", { ...w, stableMs: 600, pollMs: 100 })).toBe(true);
    expect(w.now()).toBeLessThanOrEqual(700);
  });

  it("waits while the file is missing, then while it changes, and says it waits", async () => {
    let told = 0;
    const w = world([[0, null], [3_000, "5:1"], [3_400, "9:2"]]);
    const ok = await waitForStableFile("x", { ...w, stableMs: 1_500, pollMs: 100, onWait: () => told++ });
    expect(ok).toBe(true);
    expect(w.now()).toBeGreaterThanOrEqual(4_900);
    expect(told).toBe(1);
  });

  it("gives up after the limit when the file never comes", async () => {
    const w = world([[0, null]]);
    expect(await waitForStableFile("x", { ...w, timeoutMs: 5_000, pollMs: 250 })).toBe(false);
  });
});
