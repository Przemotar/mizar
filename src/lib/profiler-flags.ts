// B691.4 (SPEC docs/redesign/b691-profiler/SPEC.md § Flags; each rule met on 28.11): the shapes the
// profiler marks by itself. Pure: the inputs are the snapshot's recorder ring, the live IPC feed,
// the window-memory samples and the native window count; the output is the folded flag list. A flag
// is quiet - the count in the profiler's title, nothing pops up (his pick).

import type { FlightLine, PageSample } from "@/lib/tauri";
import type { IpcFeedSummary } from "@/lib/profiler-ipc-feed";

export type FlagKind = "ipc-stall" | "main-late" | "long-frame" | "memory-rising" | "process-churn" | "over-budget" | "native-windows";
export type FlagSeverity = "serious" | "note";

export interface Flag {
  kind: FlagKind;
  severity: FlagSeverity;
  /** When it happened (epoch ms); folded: the first one. */
  at: number;
  /** Folded: the last one. */
  lastAt: number;
  /** How many folded into this row. */
  count: number;
  what: string;
  /** The command, the process, the window part. */
  where?: string;
  why: string;
}

/** The same kind within this long folds into one row with a count. */
export const FOLD_MS = 10 * 60_000;

// the rules' numbers, one place
export const STALL_WAIT_MS = 1000;
export const STALL_END_SPREAD_MS = 100;
export const STALL_MIN_CALLS = 3;
export const MAIN_LATE_MS = 500;
export const MAIN_SERIOUS_MS = 2000;
export const LONG_FRAME_MS = 200;
export const AFTER_INPUT_MS = 1000;
export const MEMORY_RISE_MB_PER_H = 50;
export const MEMORY_WINDOW_MS = 2 * 3600_000;
/** Less than this much history says nothing about a trend per hour. */
export const MEMORY_MIN_SPAN_MS = 3600_000;
export const CHURN_PER_MIN = 20;
export const OVER_BUDGET_MS = 5 * 60_000;
export const NATIVE_WINDOWS_MAX = 20;

/** A command's p95 budget (ms): the default, git, the settings reads that were sync until 26475f92. */
export const DEFAULT_BUDGET_MS = 1000;
const BUDGETS: Array<[RegExp, number]> = [
  [/^git_/, 1000],
  [/^cc_default_(model|effort)$/, 50],
];
export function budgetOf(cmd: string): number {
  return BUDGETS.find(([re]) => re.test(cmd))?.[1] ?? DEFAULT_BUDGET_MS;
}

/** A recorder line's own moment: the page's `at` (its batch reaches the file up to 10 s later,
 *  stamped `t` then), else `t`. NaN when neither reads. */
export function momentOf(l: FlightLine): number {
  const at = typeof l.at === "string" ? Date.parse(l.at) : NaN;
  return Number.isFinite(at) ? at : Date.parse(l.t);
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** One detection, before folding. */
export type RawFlag = Omit<Flag, "lastAt" | "count">;
type Raw = RawFlag;

/** 3 or more calls end within 100 ms of each other after waiting >= 1 s: the app's IPC stood still. */
export function ipcStalls(ring: FlightLine[]): Raw[] {
  const slow = ring
    .filter((l) => l.k === "ipc-slow" && (num(l.ms) ?? 0) >= STALL_WAIT_MS)
    .map((l) => ({ end: momentOf(l), ms: num(l.ms)!, cmd: String(l.cmd ?? "?") }))
    .filter((c) => Number.isFinite(c.end))
    .sort((a, b) => a.end - b.end);
  const out: Raw[] = [];
  let i = 0;
  while (i < slow.length) {
    let j = i;
    while (j + 1 < slow.length && slow[j + 1]!.end - slow[i]!.end <= STALL_END_SPREAD_MS) j++;
    const group = slow.slice(i, j + 1);
    if (group.length >= STALL_MIN_CALLS) {
      const longest = Math.max(...group.map((c) => c.ms));
      out.push({
        kind: "ipc-stall",
        severity: "serious",
        at: group[0]!.end,
        what: `${group.length} IPC calls ended together after waiting up to ${(longest / 1000).toFixed(1)} s`,
        where: [...new Set(group.map((c) => c.cmd))].slice(0, 4).join(", "),
        why: "calls that end at once were held by one thing - the main thread or the web view's browser",
      });
      i = j + 1;
    } else i++;
  }
  return out;
}

/** The watcher's ping waited >= 500 ms (serious from 2 s). */
export function mainLate(ring: FlightLine[]): Raw[] {
  return ring
    .filter((l) => l.k === "main-slow" && (num(l.ms) ?? 0) >= MAIN_LATE_MS)
    .map((l) => {
      const ms = num(l.ms)!;
      return {
        kind: "main-late" as const,
        severity: ms >= MAIN_SERIOUS_MS ? ("serious" as const) : ("note" as const),
        at: momentOf(l),
        what: `the main thread answered ${(ms / 1000).toFixed(1)} s late`,
        why: "every window event and IPC answer waits for the main thread",
      };
    });
}

/** A frame >= 200 ms within 1 s after his click or key (`input_ms`: the frame's end after the input). */
export function longFrames(ring: FlightLine[]): Raw[] {
  return ring
    .filter((l) => l.k === "long-frame" && (num(l.ms) ?? 0) >= LONG_FRAME_MS)
    .filter((l) => {
      const after = num(l.input_ms);
      return after !== null && after >= 0 && after <= AFTER_INPUT_MS;
    })
    .map((l) => ({
      kind: "long-frame" as const,
      severity: "note" as const,
      at: momentOf(l),
      what: `a ${num(l.ms)} ms frame right after input`,
      where: typeof l.script === "string" && l.script ? l.script : undefined,
      why: "he waited for the window to answer his click or key",
    }));
}

/** The page after its collections (the JS heap's low point per period, B691.9) grew >= 50 MB/h over
 *  the last 2 h (least squares; at least 1 h of samples). */
export function memoryRising(samples: Array<{ at: number; mb: number }>, now: number): Raw[] {
  const s = samples.filter((x) => x.at <= now && x.at >= now - MEMORY_WINDOW_MS).sort((a, b) => a.at - b.at);
  if (s.length < 3 || s[s.length - 1]!.at - s[0]!.at < MEMORY_MIN_SPAN_MS) return [];
  const hours = s.map((x) => x.at / 3600_000);
  const mx = hours.reduce((a, b) => a + b, 0) / s.length;
  const my = s.reduce((a, b) => a + b.mb, 0) / s.length;
  let sxy = 0;
  let sxx = 0;
  s.forEach((x, i) => {
    sxy += (hours[i]! - mx) * (x.mb - my);
    sxx += (hours[i]! - mx) ** 2;
  });
  const perHour = sxx > 0 ? sxy / sxx : 0;
  if (perHour < MEMORY_RISE_MB_PER_H) return [];
  return [
    {
      kind: "memory-rising",
      severity: "note",
      at: s[s.length - 1]!.at,
      what: `the page's JS heap at its low points grows ${Math.round(perHour)} MB an hour`,
      why: "memory the page's own collections do not free is held by something that keeps growing",
    },
  ];
}

/** B691.9: the memory rule's input - each period's low point of the page's JS heap, in MB. */
export function pageMemoryInput(samples: PageSample[] | undefined): Array<{ at: number; mb: number }> {
  return (samples ?? []).map((p) => ({ at: p.at_ms, mb: p.js_min_kb / 1024 }));
}

/** Mizar started >= 20 processes within a minute (the recorder's 30 s samples, their `spawns`). */
export function processChurn(ring: FlightLine[]): Raw[] {
  const s = ring
    .filter((l) => l.k === "proc" && num(l.spawns) !== null)
    .map((l) => ({ at: momentOf(l), spawns: num(l.spawns)! }))
    .filter((x) => Number.isFinite(x.at))
    .sort((a, b) => a.at - b.at);
  const out: Raw[] = [];
  for (let i = 0; i < s.length; i++) {
    // the samples whose spans fall in the minute ending at sample i
    const inMinute = s.filter((x) => x.at > s[i]!.at - 60_000 && x.at <= s[i]!.at);
    const n = inMinute.reduce((a, b) => a + b.spawns, 0);
    if (n >= CHURN_PER_MIN) {
      out.push({
        kind: "process-churn",
        severity: "note",
        at: s[i]!.at,
        what: `Mizar started ${n} processes in a minute`,
        why: "each start costs a process launch; a loop of them is a poll that should be a watch",
      });
    }
  }
  return out;
}

/** One command's p95 over its budget for 5 minutes: from the first second over, no second of it
 *  within the budget, until 5 minutes later. */
export function overBudget(feed: IpcFeedSummary[]): Raw[] {
  const runs = new Map<string, { from: number; flagged: boolean; worst: number }>();
  const out: Raw[] = [];
  for (const sec of [...feed].sort((a, b) => a.at - b.at)) {
    for (const c of sec.commands) {
      const budget = budgetOf(c.cmd);
      if (c.p95 <= budget) {
        runs.delete(c.cmd);
        continue;
      }
      const run = runs.get(c.cmd) ?? { from: sec.at, flagged: false, worst: 0 };
      run.worst = Math.max(run.worst, c.p95);
      runs.set(c.cmd, run);
      if (!run.flagged && sec.at - run.from >= OVER_BUDGET_MS) {
        run.flagged = true;
        out.push({
          kind: "over-budget",
          severity: "note",
          at: sec.at,
          what: `${c.cmd} has been over its ${budget} ms budget for 5 minutes (p95 up to ${run.worst} ms)`,
          where: c.cmd,
          why: "a command that is slow all the time is slow by design, not by bad luck",
        });
      }
    }
  }
  return out;
}

/** Mizar owns >= 20 visible native child windows (Windows; B686: 149 drag regions, every focus
 *  change moved each of them). */
export function nativeWindows(count: number | null, now: number): Raw[] {
  if (count === null || count < NATIVE_WINDOWS_MAX) return [];
  return [
    {
      kind: "native-windows",
      severity: "serious",
      at: now,
      what: `the window holds ${count} native child windows`,
      why: "WebView2 moves every one of them on each focus change and resize (B686)",
    },
  ];
}

/** The same kind within FOLD_MS of the row's last one folds into it; the worse severity wins. */
export function foldFlags(raw: Raw[]): Flag[] {
  const rows: Flag[] = [];
  const open = new Map<FlagKind, Flag>();
  for (const f of [...raw].filter((f) => Number.isFinite(f.at)).sort((a, b) => a.at - b.at)) {
    const row = open.get(f.kind);
    if (row && f.at - row.lastAt <= FOLD_MS) {
      row.count++;
      row.lastAt = f.at;
      if (f.severity === "serious") row.severity = "serious";
      continue;
    }
    const next: Flag = { ...f, lastAt: f.at, count: 1 };
    rows.push(next);
    open.set(f.kind, next);
  }
  return rows.sort((a, b) => b.lastAt - a.lastAt);
}

export interface FlagInputs {
  ring: FlightLine[];
  feed: IpcFeedSummary[];
  memory: Array<{ at: number; mb: number }>;
  nativeWindows: number | null;
  now: number;
}

/** Every rule over the inputs, one detection each. */
export function detectFlags(x: FlagInputs): RawFlag[] {
  return [
    ...ipcStalls(x.ring),
    ...mainLate(x.ring),
    ...longFrames(x.ring),
    ...memoryRising(x.memory, x.now),
    ...processChurn(x.ring),
    ...overBudget(x.feed),
    ...nativeWindows(x.nativeWindows, x.now),
  ];
}

/** A detection's identity across snapshots: an event is its kind and moment; a state (the window
 *  count, the memory trend) is its kind within one fold window, so a lasting one adds a row count
 *  every FOLD_MS instead of every snapshot. */
export function flagKey(f: RawFlag): string {
  if (f.kind === "native-windows" || f.kind === "memory-rising") return `${f.kind}@${Math.floor(f.at / FOLD_MS)}`;
  return `${f.kind}@${f.at}@${f.where ?? ""}`;
}

/** Add `next` to the detections seen so far (the ring holds 10 minutes; flags live for the run). */
export function rememberFlags(seen: Map<string, RawFlag>, next: RawFlag[]): Map<string, RawFlag> {
  let out = seen;
  for (const f of next) {
    const k = flagKey(f);
    if (out.has(k)) continue;
    if (out === seen) out = new Map(seen);
    out.set(k, f);
  }
  return out;
}

/** Every rule over the inputs, folded; the newest row first. */
export function evaluateFlags(x: FlagInputs): Flag[] {
  return foldFlags(detectFlags(x));
}
