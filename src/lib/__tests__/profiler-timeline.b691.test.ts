// B691.6: the Timeline's data - CPU by group from two snapshots, memory, the ring's points, the
// strip's time <-> x, the moment's IPC table.
import { describe, expect, it } from "vitest";
import { cpuGroupOf, cpuSeries, framePoints, ipcP95Series, latenessPoints, momentTable, ramSeries, timeAtX, valueAt, xAtTime, SPAN_MS } from "../profiler-timeline";
import type { FlightLine, ProfilerProc } from "@/lib/tauri";
import type { IpcFeedSummary } from "../profiler-ipc-feed";

const T0 = Date.parse("2026-11-28T18:00:00.000Z");
const proc = (pid: number, role: string, cpu_ms: number, privMb: number | null = 10, rssMb = 20): ProfilerProc => ({
  pid, ppid: 1, role, label: role, job: null, session_id: null, name: null, pane: false, cpu_ms, rss_kb: rssMb * 1024, private_kb: privMb === null ? null : privMb * 1024, elapsed_s: 1,
});

describe("B691.6: CPU by group, in % of a core", () => {
  it("each process's CPU time between two snapshots, added up in its group", () => {
    expect([cpuGroupOf(proc(1, "launcher", 0)), cpuGroupOf(proc(1, "session-host", 0)), cpuGroupOf(proc(1, "webview", 0)), cpuGroupOf(proc(1, "webkit", 0)), cpuGroupOf(proc(1, "attach", 0)), cpuGroupOf(proc(1, "background", 0)), cpuGroupOf(proc(1, "pty-host", 0)), cpuGroupOf(proc(1, "daemon", 0))]).toEqual([
      "mizar", "mizar", "window", "window", "panes", "panes", "panes", "daemon",
    ]);
    const s = cpuSeries([
      { at: T0, processes: [proc(1, "launcher", 1000), proc(2, "webview", 5000), proc(3, "background", 0)] },
      { at: T0 + 5000, processes: [proc(1, "launcher", 1250), proc(2, "webview", 6000), proc(3, "background", 2500), proc(4, "attach", 999)] },
    ]);
    // 250 ms of 5 s = 5 %; 1000 ms = 20 %; 2500 = 50 %; a process new in the second snapshot has no difference yet
    expect(s).toEqual([{ from: T0, at: T0 + 5000, values: { mizar: 5, window: 20, panes: 50, daemon: 0 } }]);
  });
  it("a reused pid whose time went back is left out", () => {
    const s = cpuSeries([{ at: T0, processes: [proc(1, "daemon", 9000)] }, { at: T0 + 1000, processes: [proc(1, "daemon", 10)] }]);
    expect(s[0]!.values.daemon).toBe(0);
  });
});

describe("B691.6: memory, all of Mizar's", () => {
  it("private where known, resident otherwise, in MB", () => {
    expect(ramSeries([{ at: T0, processes: [proc(1, "launcher", 0, 100), proc(2, "webkit", 0, null, 250)] }])).toEqual([{ at: T0, v: 350 }]);
  });
});

describe("B691.6: the ring's points", () => {
  const l = (k: string, ms: number, at: string): FlightLine => ({ t: "2026-11-28T18:00:09.000Z", k, ms, at });
  it("late pings and long frames at their own moment", () => {
    const ring = [l("main-slow", 700, "2026-11-28T18:00:01.000Z"), l("long-frame", 240, "2026-11-28T18:00:02.000Z"), l("long-task", 120, "2026-11-28T18:00:03.000Z"), l("ipc-slow", 9, "2026-11-28T18:00:04.000Z")];
    expect(latenessPoints(ring)).toEqual([{ at: T0 + 1000, v: 700 }]);
    expect(framePoints(ring).map((p) => p.v)).toEqual([240, 120]);
  });
  it("the IPC track is each second's worst p95", () => {
    const feed: IpcFeedSummary[] = [{ at: T0, ms: 1000, total: 2, commands: [{ cmd: "a", count: 1, p50: 1, p95: 40, max: 40 }, { cmd: "b", count: 1, p50: 1, p95: 900, max: 900 }] }];
    expect(ipcP95Series(feed)).toEqual([{ at: T0, v: 900 }]);
  });
});

describe("B691.6: the strip's time and x", () => {
  it("the right edge is the end, the left 5 minutes before; outside is clamped", () => {
    const end = T0 + SPAN_MS;
    expect(timeAtX(1000, 1000, end)).toBe(end);
    expect(timeAtX(0, 1000, end)).toBe(T0);
    expect(timeAtX(500, 1000, end)).toBe(T0 + SPAN_MS / 2);
    expect(timeAtX(-5, 1000, end)).toBe(T0);
    expect(xAtTime(T0 + SPAN_MS / 4, 1000, end)).toBe(250);
  });
  it("a value at a moment is the nearest point within reach", () => {
    const s = [{ at: T0, v: 1 }, { at: T0 + 3000, v: 2 }];
    expect(valueAt(s, T0 + 1000, 1500)).toBe(1);
    expect(valueAt(s, T0 + 2600, 1500)).toBe(2);
    expect(valueAt(s, T0 + 10_000, 1500)).toBeNull();
  });
});

describe("B691.6: the moment's IPC table", () => {
  const sec = (dt: number, cmds: Array<[string, number, number, number, number]>): IpcFeedSummary => ({
    at: T0 + dt, ms: 1000, total: 0, commands: cmds.map(([cmd, count, p50, p95, max]) => ({ cmd, count, p50, p95, max })),
  });
  it("the seconds within 2 s: calls a second, the middle p50, the worst p95 and max, the slowest first", () => {
    const feed = [
      sec(-3000, [["git_status_dir", 9, 9, 9, 9]]),
      sec(-2000, [["git_status_dir", 2, 100, 300, 3834], ["session_last_lines", 3, 4, 21, 30]]),
      sec(0, [["session_last_lines", 3, 6, 25, 40]]),
      sec(2000, [["session_last_lines", 3, 5, 22, 31]]),
      sec(2001, [["git_status_dir", 50, 1, 1, 1]]),
    ];
    expect(momentTable(feed, T0)).toEqual([
      { cmd: "git_status_dir", perSec: 0.7, p50: 100, p95: 300, max: 3834 },
      { cmd: "session_last_lines", perSec: 3, p50: 5, p95: 25, max: 40 },
    ]);
  });
  it("no seconds around it: no rows", () => {
    expect(momentTable([sec(10_000, [["a", 1, 1, 1, 1]])], T0)).toEqual([]);
  });
});
