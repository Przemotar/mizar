// B403 (owner 2026-11-01): the stalls of his live work go to the app log, folded and rate-limited,
// with what had just happened and the load.
import { describe, it, expect } from "vitest";
import { SlowFolder, formatFold } from "@/lib/slow-moments";

const ctx = { panes: 6, busy: 4, sessions: 6, hidden: false };

describe("B403 - slow moments", () => {
  it("a burst of stalls after a resize is one line naming the worst, the count and the trigger", () => {
    const f = new SlowFolder();
    f.noteTrigger({ kind: "resize", at: 1000 });
    f.add({ kind: "task", dur: 240, at: 1080 });
    f.add({ kind: "task", dur: 410, at: 1400 });
    f.add({ kind: "event", dur: 180, at: 1900, name: "pointerdown" });
    expect(f.due(2000)).toBeNull(); // still inside the burst
    const fold = f.due(4000)!;
    expect(formatFold(fold, ctx)).toBe(
      "B403 slow moment: 410 ms task (3 stalls, 830 ms in all) after resize 80 ms before · panes 6 (4 busy) · sessions 6",
    );
    expect(f.due(4100)).toBeNull();
  });

  it("at most one line per gap; a trigger long before the stall is not named", () => {
    const f = new SlowFolder();
    f.add({ kind: "task", dur: 300, at: 0 });
    expect(f.due(2000)).not.toBeNull();
    f.noteTrigger({ kind: "key", at: 2100 });
    f.add({ kind: "task", dur: 220, at: 9000 });
    expect(f.due(3500)).toBeNull(); // the gap since the last line has not passed
    const next = f.due(11000)!;
    expect(next.trigger).toBeNull();
    expect(formatFold(next, { ...ctx, hidden: true })).toBe("B403 slow moment: 220 ms task · panes 6 (4 busy) · sessions 6 · window hidden");
  });
});
