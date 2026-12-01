// E21 / "it lags" (owner 2026-11-28): `pnpm lag` sums the running app's flight recorder over a
// window: IPC calls a second by command, the slow calls, the main thread's stalls.
import { describe, expect, it } from "vitest";
import { summarize } from "../lag-report.mjs";

const T0 = Date.parse("2026-11-28T00:00:00Z");
const iso = (s) => new Date(T0 + s * 1000).toISOString();

describe("E21 lag report", () => {
  it("sums the window's IPC by command, the slow calls and the main thread's stalls", () => {
    const lines = [
      { k: "web", at: iso(30), ipc_total: 60, ipc_top: { list_subagents: 45, git_status_dir: 15 }, panes: 6 },
      { k: "web", at: iso(60), ipc_total: 30, ipc_top: { list_subagents: 30 }, panes: 6 },
      // O0147: the heap is the profiler sampler's newest low point, also one from before the window
      { k: "page-mem", at: iso(-3000), js_min_kb: 102400, period_s: 3600 },
      { k: "page-mem", at: iso(-1200), js_min_kb: 204800, period_s: 3600 },
      { k: "ipc-slow", at: iso(40), cmd: "git_status_dir", ms: 3000 },
      { k: "ipc-slow", at: iso(50), cmd: "git_status_dir", ms: 1000 },
      { k: "main-slow", at: iso(45), ms: 800 },
      { k: "main-blocked", at: iso(55), ms: 4000 },
      { k: "long-frame", at: iso(52), ms: 120, script: "onclick app.js" },
      { k: "proc", at: iso(60), working_set_kb: 204800, handles: 900, spawns: 6 },
      // outside the window: left out
      { k: "ipc-slow", at: iso(-600), cmd: "list_subagents", ms: 9000 },
    ];
    const s = summarize(lines, T0, T0 + 60_000);
    expect(s.ipcPerSec).toBe(1.5); // 90 calls in two 30 s samples
    expect(s.callsPerSec[0]).toEqual({ cmd: "list_subagents", perSec: 1.3 });
    expect(s.slowIpc).toEqual([{ cmd: "git_status_dir", n: 2, avgMs: 2000, maxMs: 3000 }]);
    expect(s.mainThread).toEqual({ late: 2, worstMs: 4000, blocked: 1 });
    expect(s.longFrames.topScripts[0]).toEqual(["onclick app.js", 120]);
    // B750: a recorder without the tree CPU fields reads them as unknown
    expect(s.process).toEqual({ workingSetMb: 200, handles: 900, spawnsPerMin: 6, treeCpuPct: null, treeProcs: null });
    expect(s.heapMb).toBe(200);
  });
});
