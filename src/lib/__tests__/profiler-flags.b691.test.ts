// B691.4: the profiler's flag rules (SPEC § Flags), each on its boundary, and the folding.
import { describe, expect, it } from "vitest";
import {
  FOLD_MS,
  budgetOf,
  evaluateFlags,
  foldFlags,
  ipcStalls,
  longFrames,
  mainLate,
  memoryRising,
  momentOf,
  nativeWindows,
  pageMemoryInput,
  overBudget,
  processChurn,
  rememberFlags,
  type RawFlag,
} from "../profiler-flags";
import type { FlightLine } from "@/lib/tauri";
import type { IpcFeedSummary } from "../profiler-ipc-feed";

const T0 = Date.parse("2026-11-28T18:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
/** A page line: its own moment in `at`, the file's stamp 10 s later in `t`. */
const web = (k: string, atMs: number, f: Record<string, unknown> = {}): FlightLine => ({ t: iso(atMs + 10_000), k, at: iso(atMs), ...f });
const rust = (k: string, atMs: number, f: Record<string, unknown> = {}): FlightLine => ({ t: iso(atMs), k, ...f });

describe("B691.4: the moment of a recorder line", () => {
  it("the page's own `at`, else the file's `t`", () => {
    expect(momentOf(web("ipc-slow", T0))).toBe(T0);
    expect(momentOf(rust("main-slow", T0))).toBe(T0);
  });
});

describe("B691.4: global IPC stall - 3 calls end within 100 ms after waiting >= 1 s", () => {
  const slow = (end: number, ms: number, cmd = "git_status_dir") => web("ipc-slow", end, { cmd, ms });
  it("3 at 1000 ms within 100 ms is one serious stall", () => {
    const f = ipcStalls([slow(T0, 1000), slow(T0 + 50, 1200, "list_active_sessions"), slow(T0 + 100, 3000)]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ kind: "ipc-stall", severity: "serious", at: T0, where: "git_status_dir, list_active_sessions" });
  });
  it("101 ms apart, a 999 ms wait, or two calls: none", () => {
    expect(ipcStalls([slow(T0, 1000), slow(T0 + 50, 1000), slow(T0 + 101, 1000)])).toEqual([]);
    expect(ipcStalls([slow(T0, 1000), slow(T0 + 50, 999), slow(T0 + 100, 1000)])).toEqual([]);
    expect(ipcStalls([slow(T0, 5000), slow(T0 + 10, 5000)])).toEqual([]);
  });
});

describe("B691.4: main thread late - >= 500 ms, serious from 2 s", () => {
  it("499 none, 500 a note, 1999 a note, 2000 serious", () => {
    const f = mainLate([499, 500, 1999, 2000].map((ms, i) => rust("main-slow", T0 + i * 1000, { ms })));
    expect(f.map((x) => x.severity)).toEqual(["note", "note", "serious"]);
  });
});

describe("B691.4: long frame - >= 200 ms within 1 s after his input", () => {
  it("200 ms at 1000 ms after input flags; 199 ms, 1001 ms after, or no input do not", () => {
    expect(longFrames([web("long-frame", T0, { ms: 200, input_ms: 1000, script: "onClick x.js" })])).toEqual([
      expect.objectContaining({ kind: "long-frame", severity: "note", where: "onClick x.js" }),
    ]);
    expect(longFrames([web("long-frame", T0, { ms: 199, input_ms: 10 })])).toEqual([]);
    expect(longFrames([web("long-frame", T0, { ms: 900, input_ms: 1001 })])).toEqual([]);
    expect(longFrames([web("long-frame", T0, { ms: 900 })])).toEqual([]);
  });
});

describe("B691.4: memory rising - >= 50 MB/h over the last 2 h, at least 1 h of samples", () => {
  const rise = (perHour: number, spanMin: number, every = 15) =>
    Array.from({ length: spanMin / every + 1 }, (_, i) => ({ at: T0 + i * every * 60_000, mb: 300 + (perHour * i * every) / 60 }));
  const end = (spanMin: number) => T0 + spanMin * 60_000;
  it("50 MB/h over 2 h flags; 49 does not", () => {
    expect(memoryRising(rise(50, 120), end(120))).toEqual([expect.objectContaining({ kind: "memory-rising", severity: "note" })]);
    expect(memoryRising(rise(49, 120), end(120))).toEqual([]);
  });
  it("needs 1 h of samples, and only the last 2 h count", () => {
    expect(memoryRising(rise(200, 59, 1), end(59))).toEqual([]);
    expect(memoryRising(rise(200, 60), end(60))).toHaveLength(1);
    // a steep first hour, flat since: the window sees only the flat 2 h
    const old = rise(500, 60).map((s) => ({ ...s, at: s.at - 3 * 3600_000 }));
    const flat = rise(0, 120);
    expect(memoryRising([...old, ...flat], end(120))).toEqual([]);
  });
});

describe("B691.9: the page's memory samples feed the memory rule", () => {
  it("each period's low point in MB at its moment; a steady climb of 60 MB/h over 2 h flags", () => {
    const samples = Array.from({ length: 9 }, (_, i) => ({ at_ms: T0 + i * 15 * 60_000, js_min_kb: (40 + i * 15) * 1024, nodes: 900, reads: 15, period_ms: 15 * 60_000 }));
    const input = pageMemoryInput(samples);
    expect(input[1]).toEqual({ at: T0 + 15 * 60_000, mb: 55 });
    expect(memoryRising(input, T0 + 120 * 60_000)).toEqual([expect.objectContaining({ kind: "memory-rising", what: "the page's JS heap at its low points grows 60 MB an hour" })]);
    expect(pageMemoryInput(undefined)).toEqual([]);
  });
});

describe("B691.4: process churn - >= 20 processes started in a minute", () => {
  const proc = (atMs: number, spawns: number) => rust("proc", atMs, { spawns, every_s: 30 });
  it("10 + 10 in two 30 s samples flags; 10 + 9 does not; samples a minute apart do not add up", () => {
    expect(processChurn([proc(T0, 10), proc(T0 + 30_000, 10)])).toEqual([expect.objectContaining({ kind: "process-churn", at: T0 + 30_000 })]);
    expect(processChurn([proc(T0, 10), proc(T0 + 30_000, 9)])).toEqual([]);
    expect(processChurn([proc(T0, 10), proc(T0 + 60_000, 10)])).toEqual([]);
  });
});

describe("B691.4: command over budget - p95 over its budget for 5 minutes", () => {
  const sec = (atMs: number, cmd: string, p95: number): IpcFeedSummary => ({ at: atMs, ms: 1000, total: 1, commands: [{ cmd, count: 1, p50: p95, p95, max: p95 }] });
  it("the budgets: default 1 s, git 1 s, the settings reads 50 ms", () => {
    expect([budgetOf("open_aux_window"), budgetOf("git_status_dir"), budgetOf("cc_default_model"), budgetOf("cc_default_effort")]).toEqual([1000, 1000, 50, 50]);
  });
  it("over from the first second to 5 minutes later flags once; 1 s short does not", () => {
    const over = (cmd: string, p95: number, mins: number) => Array.from({ length: mins * 2 + 1 }, (_, i) => sec(T0 + i * 30_000, cmd, p95));
    expect(overBudget(over("cc_default_model", 51, 5))).toEqual([expect.objectContaining({ kind: "over-budget", where: "cc_default_model", at: T0 + 300_000 })]);
    expect(overBudget(over("cc_default_model", 50, 5))).toEqual([]);
    expect(overBudget([...over("git_log", 1500, 5).slice(0, -1), sec(T0 + 299_000, "git_log", 1500)])).toEqual([]);
  });
  it("a second within the budget starts the 5 minutes again", () => {
    const feed = [sec(T0, "git_log", 2000), sec(T0 + 200_000, "git_log", 900), sec(T0 + 300_000, "git_log", 2000), sec(T0 + 500_000, "git_log", 2000)];
    expect(overBudget(feed)).toEqual([]);
  });
});

describe("B691.4: native windows - >= 20 visible child windows", () => {
  it("19 none, 20 serious, unknown none", () => {
    expect(nativeWindows(19, T0)).toEqual([]);
    expect(nativeWindows(20, T0)).toEqual([expect.objectContaining({ kind: "native-windows", severity: "serious" })]);
    expect(nativeWindows(null, T0)).toEqual([]);
  });
});

describe("B691.4: folding - the same kind within 10 minutes is one row with a count", () => {
  const raw = (kind: RawFlag["kind"], at: number, severity: RawFlag["severity"] = "note"): RawFlag => ({ kind, severity, at, what: kind, why: "" });
  it("10 minutes after the row's last one folds, a minute more does not; the worse severity wins", () => {
    const rows = foldFlags([raw("main-late", T0), raw("main-late", T0 + FOLD_MS, "serious"), raw("main-late", T0 + 2 * FOLD_MS + 60_001), raw("ipc-stall", T0 + 1, "serious")]);
    expect(rows.map((r) => [r.kind, r.count, r.severity, r.at, r.lastAt])).toEqual([
      ["main-late", 1, "note", T0 + 2 * FOLD_MS + 60_001, T0 + 2 * FOLD_MS + 60_001],
      ["main-late", 2, "serious", T0, T0 + FOLD_MS],
      ["ipc-stall", 1, "serious", T0 + 1, T0 + 1],
    ]);
  });
  it("a detection seen again in the next snapshot is not counted twice; a lasting state counts once per fold window", () => {
    const stall = raw("ipc-stall", T0, "serious");
    let seen = rememberFlags(new Map(), [stall]);
    seen = rememberFlags(seen, [{ ...stall }]);
    expect(seen.size).toBe(1);
    seen = rememberFlags(seen, [raw("native-windows", T0 + 5_000, "serious"), raw("native-windows", T0 + 10_000, "serious")]);
    expect(seen.size).toBe(2);
  });
  it("evaluateFlags runs every rule over the inputs", () => {
    const flags = evaluateFlags({ ring: [rust("main-slow", T0, { ms: 3000 })], feed: [], memory: [], nativeWindows: 149, now: T0 + 1000 });
    expect(flags.map((f) => f.kind).sort()).toEqual(["main-late", "native-windows"]);
  });
});
