import { describe, it, expect, beforeEach } from "vitest";
import {
  notePtyBytes,
  noteParserTick,
  clearPaneCounters,
  drainPaneRates,
  resetPaneCounters,
  cpuPercentFromDelta,
  createRing,
  percentile,
  formatBytes,
} from "@/lib/perf-counters";

describe("perf counters (s839 obs 14)", () => {
  beforeEach(() => resetPaneCounters());

  it("reports a rate over the drain window, not a lifetime average", () => {
    const t0 = 1_000_000;
    notePtyBytes("s1", 4_000);
    noteParserTick("s1");
    noteParserTick("s1");
    // First drain establishes the baseline window from the counter's birth.
    drainPaneRates(t0);
    notePtyBytes("s1", 2_000);
    noteParserTick("s1");
    const [rate] = drainPaneRates(t0 + 2_000);
    expect(rate).toEqual({ sessionId: "s1", bytesPerSec: 1_000, ticksPerSec: 0.5 });
  });

  it("a pane with no traffic in the window reads zero, not its last rate", () => {
    notePtyBytes("s1", 1_000);
    drainPaneRates(1_000);
    const [rate] = drainPaneRates(2_000);
    expect(rate!.bytesPerSec).toBe(0);
  });

  it("drops a pane's counters when its session closes", () => {
    notePtyBytes("s1", 10);
    notePtyBytes("s2", 10);
    clearPaneCounters("s1");
    expect(drainPaneRates(1_000).map((r) => r.sessionId)).toEqual(["s2"]);
  });

  it("derives live CPU% from accumulated CPU time, not from ps pcpu", () => {
    // 500 ms of CPU over a 1 s window = 50 % of one core.
    expect(cpuPercentFromDelta(1_000, 1_500, 0, 1_000)).toBe(50);
    // Two cores' worth is a legal answer — a multithreaded webview really does this.
    expect(cpuPercentFromDelta(0, 2_000, 0, 1_000)).toBe(200);
  });

  it("refuses to divide a window too short to mean anything, or a reused pid", () => {
    expect(cpuPercentFromDelta(0, 10, 0, 100)).toBeNull();
    expect(cpuPercentFromDelta(5_000, 10, 0, 1_000)).toBeNull();
  });

  it("keeps a fixed-capacity history", () => {
    const ring = createRing(3);
    [1, 2, 3, 4].forEach((v) => ring.push(v));
    expect(ring.values()).toEqual([2, 3, 4]);
    expect(ring.last()).toBe(4);
  });

  it("computes nearest-rank percentiles", () => {
    const v = [10, 12, 11, 40, 13, 12, 11, 12, 12, 90];
    expect(percentile(v, 0.5)).toBe(12);
    expect(percentile(v, 0.95)).toBe(90);
    expect(percentile([], 0.95)).toBeNull();
  });

  it("formats bytes in the HUD's dense idiom", () => {
    expect(formatBytes(96)).toBe("96 B");
    expect(formatBytes(812_000)).toBe("812 kB");
    expect(formatBytes(1_400_000)).toBe("1.4 MB");
  });
});
