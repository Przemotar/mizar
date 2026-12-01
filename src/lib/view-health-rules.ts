// B624: the pure rules of the view's history (view-health.ts runs them): what counts as a freeze,
// and how the history is scrubbed before a report carries it.

import { redactSecrets } from "@/lib/report";
import { redactForPublic } from "@/lib/report-github";

/** A freeze shorter than this is not brought up (the recorder keeps the short ones, B642). */
const STALL_NOTICE_MS = 5_000;
/** The window event the notice listens to. */
export const VIEW_STALL_EVENT = "lc-view-stall";

export interface ViewStall {
  /** how long it froze */
  ms: number;
  /** when it came back, ms epoch */
  at: number;
  /** what it was running, as far as the engine can tell (null: unknown) */
  doing: string | null;
}

/** A long frame the engine reported: its span (ms epoch) and its longest script. */
export interface LongFrame {
  start: number;
  end: number;
  script: string | null;
}

/** E19 B624: the freeze between two ticks, or null - a gap is a freeze only when the window was
 *  visible all through it (`visibleSince` at or before the last tick; null = hidden now): a hidden
 *  window's timers are slowed by the engine, not frozen. */
export function stallBetween(lastTick: number, now: number, visibleSince: number | null, frames: LongFrame[]): ViewStall | null {
  const gap = now - lastTick;
  if (gap < STALL_NOTICE_MS) return null;
  if (visibleSince === null || visibleSince > lastTick) return null;
  const inside = frames.filter((f) => f.end > lastTick && f.start < now).sort((a, b) => b.end - b.start - (a.end - a.start));
  return { ms: gap, at: now, doing: inside[0]?.script ?? null };
}

/** E19 B624: the history lines a report carries: tokens and secrets redacted, the home folder and
 *  the account name replaced (the public issue's own scrubber, B560), each line cut to 400 chars. */
export function scrubViewHistory(lines: string[], home: string | null): string[] {
  return lines.map((l) => redactForPublic(redactSecrets(l), home).slice(0, 400));
}

/** B742: the app's slow calls (the flight recorder's `ipc-slow` records) that overlap a freeze. */
export interface SlowCall {
  cmd: string;
  /** how many of its calls were slow in the window */
  n: number;
  /** the longest one, ms */
  maxMs: number;
}

/** B742: what a freeze report says by itself - the freeze and the calls that were slow during it. */
export interface FreezeFacts extends ViewStall {
  slowCalls: SlowCall[];
}

/** B742 (report 2026-11-27-1944): the flight recorder's slow calls that ran during the freeze
 *  (`at` = when a call started; it overlaps when it ended after the freeze began and started before
 *  it ended), grouped by command, the longest first; at most 5. Lines that are not JSON are skipped. */
export function slowCallsDuring(stall: ViewStall, flight: string[]): SlowCall[] {
  const from = stall.at - stall.ms;
  const by = new Map<string, SlowCall>();
  for (const line of flight) {
    let r: { k?: unknown; cmd?: unknown; ms?: unknown; at?: unknown };
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (r.k !== "ipc-slow" || typeof r.cmd !== "string" || typeof r.ms !== "number" || typeof r.at !== "string") continue;
    const start = Date.parse(r.at);
    if (!Number.isFinite(start) || start > stall.at || start + r.ms < from) continue;
    const c = by.get(r.cmd) ?? { cmd: r.cmd, n: 0, maxMs: 0 };
    c.n += 1;
    c.maxMs = Math.max(c.maxMs, r.ms);
    by.set(r.cmd, c);
  }
  return [...by.values()].sort((a, b) => b.maxMs - a.maxMs).slice(0, 5);
}
