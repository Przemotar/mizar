// B750 (B684 parts 2-3, the user 28.11: Mizar's footprint on the machine): the lag summary carries the
// process tree's CPU, and a saved footprint line names each budget it misses.
import { describe, it, expect } from "vitest";
import { FOOTPRINT_BUDGETS, footprintLine, summarize } from "../lag-report.mjs";

const T = Date.parse("2026-12-01T12:00:00Z");
const rec = (k, s, extra) => ({ k, t: new Date(T - s * 1000).toISOString(), ...extra });

describe("B750: the footprint of a window of work", () => {
  const lines = [
    rec("web", 60, { ipc_total: 30, ipc_top: { list_background_sessions: 30 }, panes: 6 }),
    rec("web", 30, { ipc_total: 30, ipc_top: { list_background_sessions: 30 }, panes: 6 }),
    rec("proc", 60, { working_set_kb: 300 * 1024, handles: 900, spawns: 2, tree_cpu_pct: 1.5, tree_procs: 14 }),
    rec("proc", 30, { working_set_kb: 310 * 1024, handles: 910, spawns: 1, tree_cpu_pct: 2.5, tree_procs: 15 }),
  ];
  const s = summarize(lines, T - 120_000, T);

  it("averages the tree's CPU over the window and keeps its size", () => {
    expect(s.process.treeCpuPct).toBe(2);
    expect(s.process.treeProcs).toBe(15);
  });

  it("a footprint within its budgets misses none", () => {
    const l = footprintLine(s, T);
    expect(l.over).toEqual([]);
    expect(l.t).toBe("2026-12-01T12:00:00.000Z");
    expect(l.workingSetMb).toBe(310);
  });

  it("each budget fails on an injected regression", () => {
    const bad = { ...s, ipcPerSec: 8.5, process: { ...s.process, spawnsPerMin: 336, treeCpuPct: 12, workingSetMb: 900 } };
    expect(footprintLine(bad, T).over).toEqual([
      `ipcPerSec 8.5 > ${FOOTPRINT_BUDGETS.ipcPerSec}`,
      `spawnsPerMin 336 > ${FOOTPRINT_BUDGETS.spawnsPerMin}`,
      `treeCpuPct 12 > ${FOOTPRINT_BUDGETS.treeCpuPct}`,
      `workingSetMb 900 > ${FOOTPRINT_BUDGETS.workingSetMb}`,
    ]);
  });

  it("an old recorder without the CPU figure misses nothing on it", () => {
    const old = summarize(lines.map((l) => Object.fromEntries(Object.entries(l).filter(([k]) => !k.startsWith("tree_")))), T - 120_000, T);
    expect(old.process.treeCpuPct).toBeNull();
    expect(footprintLine(old, T).over).toEqual([]);
  });
});
