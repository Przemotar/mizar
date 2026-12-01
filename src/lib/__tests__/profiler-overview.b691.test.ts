// B691.5: the Overview's four tiles - each tile's state on its edges, its number and its series.
import { describe, expect, it } from "vitest";
import { ipcTile, memoryTile, pageProcess, perSecond, processesTile, responsivenessTile, type OverviewInputs } from "../profiler-overview";
import type { FlightLine, ProfilerProc, ProfilerSnapshot } from "@/lib/tauri";
import type { Flag } from "../profiler-flags";

const NOW = Date.parse("2026-11-28T18:00:00.000Z");
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();
const line = (k: string, s: number, f: Record<string, unknown> = {}): FlightLine => ({ t: ago(s), k, ...f });
const proc = (role: string, label: string, privateMb: number | null, rssMb = 100): ProfilerProc => ({
  pid: Math.floor(Math.random() * 1e6), ppid: 1, role, label, job: null, session_id: null, name: null, pane: false,
  cpu_ms: 0, rss_kb: rssMb * 1024, private_kb: privateMb === null ? null : privateMb * 1024, elapsed_s: 60,
});
const snap = (ring: FlightLine[], processes: ProfilerProc[] = [], recorder = true): ProfilerSnapshot => ({
  supported: true, note: null, sampled_at_ms: NOW, cost_ms: 1, launcher_pid: 1, recorder, ring_minutes: 10, processes, ring, native_windows: null,
});
const input = (o: Partial<OverviewInputs>): OverviewInputs => ({ now: NOW, snapshot: null, history: [], feed: [], flags: [], ...o });
const flag = (kind: Flag["kind"], lastAt: number, what: string = kind): Flag => ({ kind, severity: "note", at: lastAt, lastAt, count: 1, what, why: "" });

describe("B691.5: the series is per second of the last minute", () => {
  it("each point in its second, the largest kept, older than 60 s left out", () => {
    const s = perSecond([{ at: NOW, v: 5 }, { at: NOW - 200, v: 9 }, { at: NOW - 59_500, v: 3 }, { at: NOW - 61_000, v: 99 }], NOW);
    expect(s).toHaveLength(60);
    expect(s[59]).toBe(9);
    expect(s[0]).toBe(3);
    expect(Math.max(...s)).toBe(9);
  });
});

describe("B691.5: Responsiveness - the main thread's lateness", () => {
  it("one late ping of 30 is not the p95; two are; the longest sets the state", () => {
    const one = responsivenessTile(input({ snapshot: snap([line("main-slow", 10, { ms: 499 })]) }));
    expect([one.state, one.value]).toEqual(["good", "< 200 ms"]);
    const two = responsivenessTile(input({ snapshot: snap([line("main-slow", 10, { ms: 2000 }), line("main-slow", 20, { ms: 500 })]) }));
    expect([two.state, two.value]).toEqual(["stall", "500 ms"]);
    const rising = responsivenessTile(input({ snapshot: snap([line("main-slow", 10, { ms: 500 })]) }));
    expect(rising.state).toBe("rising");
    expect(responsivenessTile(input({ snapshot: snap([line("main-slow", 61, { ms: 9000 })]) })).state).toBe("good");
  });
});

describe("B691.5: IPC - the longest wait in the last minute", () => {
  const sec = (s: number, max: number) => ({ at: NOW - s * 1000, ms: 1000, total: 1, commands: [{ cmd: "git_status_dir", count: 1, p50: max, p95: max, max }] });
  it("under 1 s good, from 1 s rising, from 3 s or a stall flag a stall", () => {
    expect(ipcTile(input({ feed: [sec(5, 999)] })).state).toBe("good");
    expect(ipcTile(input({ feed: [sec(5, 1000)] })).state).toBe("rising");
    expect(ipcTile(input({ snapshot: snap([line("ipc-slow", 5, { ms: 3000 })]) })).state).toBe("stall");
    expect(ipcTile(input({ feed: [sec(5, 10)], flags: [flag("ipc-stall", NOW - 30_000)] })).state).toBe("stall");
    expect(ipcTile(input({ feed: [sec(5, 1500)] })).value).toBe("1.5 s");
  });
});

describe("B691.5: Window memory - the page's own process", () => {
  it("the largest renderer's private bytes; resident where the platform has no private number", () => {
    const procs = [proc("webview", "WebView2 renderer", 120), proc("webview", "WebView2 renderer", 303), proc("webview", "WebView2 gpu-process", 900)];
    expect(pageProcess(procs)?.private_kb).toBe(303 * 1024);
    const t = memoryTile(input({ snapshot: snap([], procs) }));
    expect([t.state, t.value, t.line]).toEqual(["good", "303.0 MB", "the page's process, private"]);
    const mac = memoryTile(input({ snapshot: snap([], [proc("webkit", "WebContent", null, 250)]) }));
    expect([mac.value, mac.line]).toEqual(["250.0 MB", "the page's process, resident"]);
  });
  it("rising with the memory flag, its words the line", () => {
    const t = memoryTile(input({ flags: [flag("memory-rising", NOW - 3600_000, "the window's memory after GC grows 65 MB an hour")] }));
    expect([t.state, t.line]).toEqual(["rising", "the window's memory after GC grows 65 MB an hour"]);
  });
});

describe("B691.5: Mizar's processes - started a minute, alive", () => {
  it("the starts of the last minute and the tree's size; rising with a churn flag", () => {
    const procs = [proc("launcher", "launcher", 40), proc("daemon", "Claude Code daemon", 500)];
    const t = processesTile(input({ snapshot: snap([line("proc", 10, { spawns: 3 }), line("proc", 40, { spawns: 4 }), line("proc", 70, { spawns: 50 })], procs) }));
    expect([t.state, t.value, t.line]).toEqual(["good", "7 / min", "started in the last minute · 2 alive"]);
    expect(processesTile(input({ snapshot: snap([], procs), flags: [flag("process-churn", NOW - 60_000)] })).state).toBe("rising");
  });
  it("without the recorder the starts are not known: the tree's size, said so", () => {
    const t = processesTile(input({ snapshot: snap([], [proc("launcher", "launcher", 40)], false) }));
    expect(t.value).toBe("1");
    expect(t.line).toContain("flight recorder");
  });
});
