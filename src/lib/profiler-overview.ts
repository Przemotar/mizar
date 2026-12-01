// B691.5 (SPEC § The window, view 1; mockup version 2, the health board): the Overview's four tiles,
// each a state, a number, a line under it and a 60 s series. Pure: the inputs are what the profiler
// window already holds (the snapshot's ring and process tree, the snapshots before it, the live IPC
// feed, the folded flags).

import type { FlightLine, ProfilerProc, ProfilerSnapshot } from "@/lib/tauri";
import type { IpcFeedSummary } from "@/lib/profiler-ipc-feed";
import { formatKb } from "@/lib/format-bytes";
import { MAIN_LATE_MS, MAIN_SERIOUS_MS, STALL_WAIT_MS, momentOf, type Flag } from "@/lib/profiler-flags";

export type TileState = "good" | "rising" | "stall";
export interface Tile {
  id: "responsiveness" | "ipc" | "memory" | "processes";
  label: string;
  state: TileState;
  value: string;
  line: string;
  /** Oldest first; the sparkline scales it to its own maximum. */
  series: number[];
}

export const WINDOW_MS = 60_000;
/** The main-thread watcher pings every 2 s and notes a ping late by 200 ms or more (main_thread_watch.rs). */
export const PING_EVERY_MS = 2000;
export const PING_NOTED_MS = 200;
/** An IPC wait this long is a stall on the tile (the flag rule's own stall needs 3 calls at once). */
export const IPC_STALL_TILE_MS = 3000;

export interface OverviewInputs {
  now: number;
  snapshot: ProfilerSnapshot | null;
  /** The snapshots of the last minutes, oldest first (the window keeps them). */
  history: Array<{ at: number; processes: ProfilerProc[] }>;
  feed: IpcFeedSummary[];
  flags: Flag[];
}

export function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

const recent = (l: FlightLine, now: number) => momentOf(l) > now - WINDOW_MS && momentOf(l) <= now;
const flagged = (flags: Flag[], kind: Flag["kind"], since: number) => flags.find((f) => f.kind === kind && f.lastAt >= since);

/** Per second of the last 60 s (oldest first), the largest value that fell in it. */
export function perSecond(points: Array<{ at: number; v: number }>, now: number): number[] {
  const out = Array<number>(60).fill(0);
  for (const p of points) {
    const i = 59 - Math.floor((now - p.at) / 1000);
    if (i >= 0 && i < 60) out[i] = Math.max(out[i]!, p.v);
  }
  return out;
}

export function responsivenessTile(x: OverviewInputs): Tile {
  const late = (x.snapshot?.ring ?? []).filter((l) => l.k === "main-slow" && recent(l, x.now)).map((l) => ({ at: momentOf(l), v: Number(l.ms) || 0 }));
  const sorted = late.map((p) => p.v).sort((a, b) => b - a);
  // p95 of the minute's 30 pings: the ones not noted were under PING_NOTED_MS
  const pings = WINDOW_MS / PING_EVERY_MS;
  const fromTop = pings - Math.ceil(0.95 * pings); // the p95 is the (fromTop + 1)-th largest
  const p95 = sorted[fromTop];
  const worst = sorted[0] ?? 0;
  return {
    id: "responsiveness",
    label: "Responsiveness",
    state: worst >= MAIN_SERIOUS_MS ? "stall" : worst >= MAIN_LATE_MS ? "rising" : "good",
    value: p95 === undefined ? `< ${PING_NOTED_MS} ms` : fmtMs(p95),
    line: worst > 0 ? `main-thread lateness, p95 of 60 s · longest ${fmtMs(worst)}` : "main-thread lateness, p95 of 60 s",
    series: perSecond(late, x.now),
  };
}

export function ipcTile(x: OverviewInputs): Tile {
  const fromFeed = x.feed.filter((s) => s.at > x.now - WINDOW_MS && s.at <= x.now).map((s) => ({ at: s.at, v: Math.max(0, ...s.commands.map((c) => c.max)) }));
  const fromRing = (x.snapshot?.ring ?? []).filter((l) => l.k === "ipc-slow" && recent(l, x.now)).map((l) => ({ at: momentOf(l), v: Number(l.ms) || 0 }));
  const points = [...fromFeed, ...fromRing];
  const longest = Math.max(0, ...points.map((p) => p.v));
  const stalled = flagged(x.flags, "ipc-stall", x.now - WINDOW_MS);
  return {
    id: "ipc",
    label: "IPC",
    state: stalled || longest >= IPC_STALL_TILE_MS ? "stall" : longest >= STALL_WAIT_MS ? "rising" : "good",
    value: fmtMs(longest),
    line: fromFeed.length ? "the longest wait in 60 s" : "the longest wait in 60 s · waiting for the main window's calls",
    series: perSecond(points, x.now),
  };
}

/** The page's own process: the largest WebView2 renderer (Windows) or WebKit WebContent (the Mac). */
export function pageProcess(procs: ProfilerProc[]): ProfilerProc | null {
  const pages = procs.filter((p) => (p.role === "webview" && /renderer/i.test(p.label)) || (p.role === "webkit" && /WebContent/.test(p.label)));
  return pages.sort((a, b) => (b.private_kb ?? b.rss_kb) - (a.private_kb ?? a.rss_kb))[0] ?? null;
}
const kbOf = (p: ProfilerProc | null) => (p ? (p.private_kb ?? p.rss_kb) : 0);

export function memoryTile(x: OverviewInputs): Tile {
  const page = pageProcess(x.snapshot?.processes ?? []);
  const rising = flagged(x.flags, "memory-rising", 0);
  const series = x.history.filter((h) => h.at > x.now - WINDOW_MS).map((h) => kbOf(pageProcess(h.processes)) / 1024);
  return {
    id: "memory",
    label: "Window memory",
    state: rising ? "rising" : "good",
    value: page ? formatKb(kbOf(page) * 1024) : "-",
    line: rising ? rising.what : page?.private_kb != null ? "the page's process, private" : "the page's process, resident",
    series,
  };
}

export function processesTile(x: OverviewInputs): Tile {
  const procs = x.snapshot?.processes ?? [];
  const samples = (x.snapshot?.ring ?? []).filter((l) => l.k === "proc" && recent(l, x.now));
  const started = samples.reduce((a, l) => a + (Number(l.spawns) || 0), 0);
  const churn = flagged(x.flags, "process-churn", x.now - 10 * WINDOW_MS);
  const counted = x.snapshot?.recorder ?? false;
  return {
    id: "processes",
    label: "Mizar's processes",
    state: churn ? "rising" : "good",
    value: counted ? `${started} / min` : `${procs.length}`,
    line: counted ? `started in the last minute · ${procs.length} alive` : "alive (starts are counted in a build with the flight recorder)",
    series: x.history.filter((h) => h.at > x.now - WINDOW_MS).map((h) => h.processes.length),
  };
}

export function overviewTiles(x: OverviewInputs): Tile[] {
  return [responsivenessTile(x), ipcTile(x), memoryTile(x), processesTile(x)];
}
