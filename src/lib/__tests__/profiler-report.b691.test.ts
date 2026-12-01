// B691.8: a report from the profiler - its name, the JSON beside it, its markdown.
import { describe, expect, it } from "vitest";
import { prefillWords, profilerAttachment, profilerReportMarkdown, profilerReportStem, reportIpc, type ProfilerReportInputs } from "../profiler-report";
import type { Flag } from "../profiler-flags";
import type { ProfilerSnapshot } from "@/lib/tauri";

const NOW = new Date(2026, 10, 28, 21, 5, 30).getTime();
const flag: Flag = { kind: "ipc-stall", severity: "serious", at: NOW - 60_000, lastAt: NOW - 20_000, count: 2, what: "3 IPC calls ended together after waiting up to 3.8 s", where: "git_status_dir", why: "held by one thing" };
const snapshot: ProfilerSnapshot = {
  supported: true, note: null, sampled_at_ms: NOW, cost_ms: 30, launcher_pid: 100, recorder: true, ring_minutes: 10, native_windows: 6,
  processes: [{ pid: 111, ppid: 110, role: "webview", label: "WebView2 renderer", job: null, session_id: null, name: null, pane: false, cpu_ms: 1, rss_kb: 1, private_kb: 300 * 1024, elapsed_s: 9 }],
  ring: [{ t: new Date(NOW - 20_000).toISOString(), k: "ipc-slow", cmd: "git_status_dir", ms: 3834 }],
};
const feed = [
  { at: NOW - 21_000, ms: 1000, total: 1, commands: [{ cmd: "git_status_dir", count: 1, p50: 3834, p95: 3834, max: 3834 }] },
  { at: NOW - 5_000, ms: 1000, total: 1, commands: [{ cmd: "pty_send_keys", count: 4, p50: 2, p95: 3, max: 3 }] },
];
const inputs = (o: Partial<ProfilerReportInputs> = {}): ProfilerReportInputs => ({ trigger: { kind: "flag", flag }, words: "froze while typing", now: NOW, snapshot, feed, flags: [flag], pageMemory: null, ...o });

describe("B691.8: the report's name", () => {
  it("<stamp>-profiler-<what>: the flag's kind, 'moment', or his first words", () => {
    expect(profilerReportStem({ kind: "flag", flag }, "x", NOW)).toBe("2026-11-28-2105-profiler-ipc-stall");
    expect(profilerReportStem({ kind: "moment", at: NOW }, "x", NOW)).toBe("2026-11-28-2105-profiler-moment");
    expect(profilerReportStem({ kind: "odd" }, "Fenêtre gelée!", NOW)).toBe("2026-11-28-2105-profiler-fenetre-gelee");
    expect(profilerReportStem({ kind: "odd" }, "  ", NOW)).toBe("2026-11-28-2105-profiler-something-odd");
  });
  it("the field starts with the flag's own words, the moment's time, or nothing", () => {
    expect(prefillWords({ kind: "flag", flag })).toBe(flag.what);
    expect(prefillWords({ kind: "moment", at: NOW })).toBe("the moment 21:05:30 on the Timeline");
    expect(prefillWords({ kind: "odd" })).toBe("");
  });
});

describe("B691.8: the JSON beside the report", () => {
  it("holds the recorder's minutes, the tree, the page's memory, the flags, the IPC table and feed", () => {
    const a = profilerAttachment(inputs({ pageMemory: { supported: true, note: null, collected: false, took_ms: 3, nodes: 700, documents: 1, listeners: 300, js_used_kb: 1, js_total_kb: 2, embedder_kb: 3, backing_kb: 4 } }));
    expect(Object.keys(a)).toEqual(["format", "kind", "made_at", "trigger", "words", "recorder", "processes", "native_windows", "page_memory", "flags", "ipc", "ipc_feed"]);
    expect(a.trigger).toEqual({ kind: "flag", at: new Date(NOW - 20_000).toISOString(), flag });
    expect(a.recorder).toEqual({ compiled_in: true, minutes: 10, lines: snapshot.ring });
    expect(a.processes).toHaveLength(1);
    expect(a.page_memory?.nodes).toBe(700);
    // the table around the flag's last moment: the stall's second, not the later one
    expect(a.ipc.commands.map((c) => c.cmd)).toEqual(["git_status_dir"]);
    expect(a.ipc_feed).toHaveLength(2);
    expect(JSON.parse(JSON.stringify(a))).toEqual(a);
  });
  it("his words go through the secret filter", () => {
    expect(profilerAttachment(inputs({ words: "token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH" })).words).not.toContain("sk-ant-api03-abcdef");
  });
  it("something odd takes the last minute's calls", () => {
    expect(reportIpc(inputs({ trigger: { kind: "odd" } })).commands.map((c) => c.cmd).sort()).toEqual(["git_status_dir", "pty_send_keys"]);
  });
});

describe("B691.8: the markdown", () => {
  it("says what it is about, his words, the flag, the heaviest processes and the IPC table", () => {
    const md = profilerReportMarkdown(inputs());
    expect(md).toMatch(/^# Profiler report: froze while typing/);
    expect(md).toContain("- **His words**: froze while typing");
    expect(md).toContain("## The flag");
    expect(md).toContain("| WebView2 renderer | webview | 300.0 MB |");
    expect(md).toContain("| git_status_dir | 1 | 3834 | 3834 | 3834 |");
  });
  it("a command name with a pipe stays in its table cell", () => {
    const withPipe = [{ at: NOW - 20_000, ms: 1000, total: 1, commands: [{ cmd: "plugin:event|emit", count: 1, p50: 2, p95: 3, max: 3 }] }];
    expect(profilerReportMarkdown(inputs({ feed: withPipe }))).toContain("| plugin:event\\|emit | 1 | 2 | 3 | 3 |");
  });
  it("a build without the recorder says so", () => {
    expect(profilerReportMarkdown(inputs({ snapshot: { ...snapshot, recorder: false, ring: [] } }))).toContain("not compiled into this build");
  });
});
