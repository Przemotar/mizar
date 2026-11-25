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
