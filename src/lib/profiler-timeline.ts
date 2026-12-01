// B691.6 (SPEC § The window, view 2; mockup version 1): the Timeline's data - tracks over the last
// 5 minutes (60 s visible, scrolled back), the moment a click picks and its IPC table. Pure: the
// inputs are what the profiler window holds (its snapshots, the ring, the live IPC feed, the flags).

import type { FlightLine, ProfilerProc } from "@/lib/tauri";
import type { IpcFeedSummary } from "@/lib/profiler-ipc-feed";
import { momentOf, type Flag } from "@/lib/profiler-flags";
import { percentile } from "@/lib/perf-counters";

export const SPAN_MS = 5 * 60_000;
export const VISIBLE_MS = 60_000;
/** The moment's IPC table covers this much on each side of the cursor. */
export const MOMENT_HALF_MS = 2000;

export type CpuGroup = "mizar" | "window" | "panes" | "daemon";
/** Stacked bottom to top in this order; the colours follow the group, never its rank. */
export const CPU_GROUPS: Array<{ id: CpuGroup; label: string }> = [
  { id: "mizar", label: "Mizar" },
  { id: "window", label: "Window (WebView2)" },
  { id: "panes", label: "Panes' sessions" },
  { id: "daemon", label: "Claude Code daemon" },
];

export function cpuGroupOf(p: ProfilerProc): CpuGroup {
  if (p.role === "webview" || p.role === "webkit") return "window";
  if (p.role === "daemon") return "daemon";
  if (p.role === "launcher" || p.role === "session-host") return "mizar";
  return "panes";
}

export interface Point {
  at: number;
  v: number;
}

/** CPU per group between consecutive snapshots (`from` .. `at`), in % of one core (a process seen
 *  in both): the average over that interval, drawn as a block across it. */
export function cpuSeries(history: Array<{ at: number; processes: ProfilerProc[] }>): Array<{ from: number; at: number; values: Record<CpuGroup, number> }> {
  const out: Array<{ from: number; at: number; values: Record<CpuGroup, number> }> = [];
  for (let i = 1; i < history.length; i++) {
    const prev = history[i - 1]!;
    const cur = history[i]!;
    const dt = cur.at - prev.at;
    if (dt <= 0) continue;
    const before = new Map(prev.processes.map((p) => [p.pid, p.cpu_ms]));
    const values: Record<CpuGroup, number> = { mizar: 0, window: 0, panes: 0, daemon: 0 };
    for (const p of cur.processes) {
      const was = before.get(p.pid);
      if (was === undefined || p.cpu_ms < was) continue;
      values[cpuGroupOf(p)] += ((p.cpu_ms - was) / dt) * 100;
    }
    out.push({ from: prev.at, at: cur.at, values });
  }
  return out;
}

/** Every process's memory added up per snapshot, MB (private where the platform has it). */
export function ramSeries(history: Array<{ at: number; processes: ProfilerProc[] }>): Point[] {
  return history.map((h) => ({ at: h.at, v: h.processes.reduce((a, p) => a + (p.private_kb ?? p.rss_kb), 0) / 1024 }));
}

const points = (ring: FlightLine[], kinds: string[]): Point[] =>
  ring
    .filter((l) => kinds.includes(l.k))
    .map((l) => ({ at: momentOf(l), v: Number(l.ms) || 0 }))
    .filter((p) => Number.isFinite(p.at));

/** The watcher's late pings (it notes one from 200 ms). */
export const latenessPoints = (ring: FlightLine[]) => points(ring, ["main-slow"]);
/** The page's long frames (the recorder notes one from 100 ms). */
export const framePoints = (ring: FlightLine[]) => points(ring, ["long-frame", "long-task"]);

/** The worst command's p95 in each second of the live feed. */
export function ipcP95Series(feed: IpcFeedSummary[]): Point[] {
  return feed.map((s) => ({ at: s.at, v: Math.max(0, ...s.commands.map((c) => c.p95)) }));
}

/** Where the flags are, for their marks on the tracks: global stalls and the others. */
export function flagMarks(flags: Flag[]): Array<{ at: number; serious: boolean }> {
  return flags.map((f) => ({ at: f.lastAt, serious: f.severity === "serious" }));
}

/** The moment under x on a strip `width` px wide that ends at `end` and spans `span` ms. */
export function timeAtX(x: number, width: number, end: number, span = SPAN_MS): number {
  const f = Math.min(1, Math.max(0, x / Math.max(1, width)));
  return end - span + f * span;
}

export function xAtTime(t: number, width: number, end: number, span = SPAN_MS): number {
  return ((t - (end - span)) / span) * width;
}

export interface MomentRow {
  cmd: string;
  perSec: number;
  p50: number;
  p95: number;
  max: number;
}

/** The IPC commands around `t` (± MOMENT_HALF_MS): calls a second, the median of the seconds' p50s,
 *  the worst p95 and max; the slowest first. */
export function momentTable(feed: IpcFeedSummary[], t: number, half = MOMENT_HALF_MS): MomentRow[] {
  const near = feed.filter((s) => Math.abs(s.at - t) <= half);
  if (!near.length) return [];
  const seconds = Math.max(1, near.reduce((a, s) => a + s.ms, 0) / 1000);
  const by = new Map<string, { count: number; p50s: number[]; p95: number; max: number }>();
  for (const s of near) {
    for (const c of s.commands) {
      const r = by.get(c.cmd) ?? { count: 0, p50s: [], p95: 0, max: 0 };
      r.count += c.count;
      r.p50s.push(c.p50);
      r.p95 = Math.max(r.p95, c.p95);
      r.max = Math.max(r.max, c.max);
      by.set(c.cmd, r);
    }
  }
  return [...by.entries()]
    .map(([cmd, r]) => ({ cmd, perSec: Math.round((r.count / seconds) * 10) / 10, p50: percentile(r.p50s, 0.5)!, p95: r.p95, max: r.max }))
    .sort((a, b) => b.p95 - a.p95 || b.perSec - a.perSec || a.cmd.localeCompare(b.cmd));
}

/** The value of a series at `t`: the point nearest within `within` ms, else null. */
export function valueAt(series: Point[], t: number, within: number): number | null {
  let best: Point | null = null;
  for (const p of series) if (Math.abs(p.at - t) <= within && (!best || Math.abs(p.at - t) < Math.abs(best.at - t))) best = p;
  return best ? best.v : null;
}
