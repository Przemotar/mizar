// B691.7: the Processes tree, a process's CPU over the last minute, the page's memory by part.
import { describe, expect, it } from "vitest";
import { cpuOfPid, memoryParts, processTree, windowProcessLabel } from "../profiler-processes";
import type { PageMemory, ProfilerProc } from "@/lib/tauri";

const proc = (pid: number, role: string, label: string, extra: Partial<ProfilerProc> = {}): ProfilerProc => ({
  pid, ppid: 1, role, label, job: null, session_id: null, name: null, pane: false, cpu_ms: 0, rss_kb: 1024, private_kb: 1024, elapsed_s: 60, ...extra,
});

describe("B691.7: the tree", () => {
  const procs = [
    proc(90, "daemon", "Claude Code daemon"),
    proc(130, "background", "background a4a4f6ae", { job: "a4a4f6ae", name: "alpha", pane: true }),
    proc(120, "attach", "claude attach a4a4f6ae", { job: "a4a4f6ae", pane: true }),
    proc(131, "pty-host", "pty host a4a4f6ae", { job: "a4a4f6ae", pane: true }),
    proc(140, "claude", "claude 2b9c0e1d", { session_id: "2b9c0e1d-0000-4000-8000-000000000001", pane: true }),
    proc(111, "webview", "WebView2 renderer", { private_kb: 300 * 1024 }),
    proc(113, "webview", "WebView2 renderer", { private_kb: 40 * 1024 }),
    proc(112, "webview", "WebView2 gpu-process", { private_kb: 400 * 1024 }),
    proc(100, "launcher", "launcher"),
    proc(150, "session-host", "session host"),
  ];
  it("Mizar with its window's processes by type, each pane with its processes, the daemon last", () => {
    const rows = processTree(procs).map((r) => `${"  ".repeat(r.depth)}${r.label}${r.page ? " *" : ""}`);
    expect(rows).toEqual([
      "Mizar",
      "  WebView2 · GPU",
      "  WebView2 · page (the main window) *",
      "  WebView2 · page",
      "  Session host",
      "Panes",
      "  2b9c0e1d",
      "    claude",
      "  alpha",
      "    claude attach",
      "    Claude Code background session",
      "    its pty host",
      "Claude Code daemon",
    ]);
  });
  it("the window processes' names by type", () => {
    expect(["WebView2", "WebView2 utility", "WebView2 crashpad-handler"].map((l) => windowProcessLabel(proc(1, "webview", l)))).toEqual(["WebView2 · browser", "WebView2 · utility", "WebView2 · crash handler"]);
    expect(windowProcessLabel(proc(1, "webkit", "WebContent"))).toBe("WebKit · WebContent");
  });
  it("no panes: no Panes group", () => {
    expect(processTree([proc(100, "launcher", "launcher")]).map((r) => r.label)).toEqual(["Mizar"]);
  });
});

describe("B691.7: one process's CPU over the last minute", () => {
  it("% of a core between snapshots it is in; older than the minute, absent, or reset left out", () => {
    const h = (at: number, cpu: number | null) => ({ at, processes: cpu === null ? [] : [proc(7, "daemon", "d", { cpu_ms: cpu })] });
    const T = 1_000_000;
    expect(cpuOfPid([h(T - 70_000, 0), h(T - 65_000, 500), h(T - 5_000, 1000), h(T, 1500), h(T + 5_000, null)], 7, T)).toEqual([(500 / 60_000) * 100, 10]);
    expect(cpuOfPid([h(T - 5000, 9000), h(T, 10)], 7, T)).toEqual([]);
  });
});

describe("B691.7: the page's memory by part", () => {
  const mem = (o: Partial<PageMemory>): PageMemory => ({ supported: true, note: null, collected: false, took_ms: 4, nodes: 1, documents: 1, listeners: 1, js_used_kb: 1, js_total_kb: null, embedder_kb: null, backing_kb: null, ...o });
  it("the JS heap, Blink, buffers and the rest of the process's private bytes", () => {
    expect(memoryParts(mem({ js_total_kb: 50_000, embedder_kb: 90_000, backing_kb: 1_000 }), 300_000)).toEqual([
      { id: "js", label: "JavaScript heap", kb: 50_000 },
      { id: "blink", label: "DOM and Blink", kb: 90_000 },
      { id: "backing", label: "Buffers", kb: 1_000 },
      { id: "other", label: "Other (layers, code, the engine)", kb: 159_000 },
    ]);
  });
  it("a part the engine does not report stays in other; never below zero", () => {
    expect(memoryParts(mem({ js_total_kb: 50_000 }), 40_000).map((p) => [p.id, p.kb])).toEqual([["js", 50_000], ["other", 0]]);
  });
});
