// B377 (his voice notes 2026-10-24, by mail; delegated pick 2026-10-27, docs/redesign/b377/SPEC.md):
// every session shows when its last message was and whether its prompt cache is still warm, in the
// session list too - "warm until HH:MM", a colour near the end, no keep-alive ping. The fact comes
// from Claude Code's own statusline report (prompt_cache.warm / expires_at) when there is one, else
// from the clock: the last turn's end plus the cache's TTL. Pure, so every case is a unit test.

import { DEFAULT_CACHE_TTL_MS, compactDuration } from "@/lib/pane-signal";
import { clockOf } from "@/lib/session-changes";
import type { StatuslineReading } from "@/lib/ipc/statusline-feed";

export type CacheKind = "warm" | "ending" | "cold";

export interface SessionCache {
  kind: CacheKind;
  /** When it goes (or went) cold; null = cold by Claude Code's report with no expiry known. */
  untilMs: number | null;
  /** The last message (the last turn's end); null = not known. */
  lastMs: number | null;
  source: "cc" | "clock";
}

/** The footer's "msg" turns yellow at 45 min of a 1 h cache: the same last quarter-hour here. */
export const CACHE_ENDING_MS = 15 * 60_000;

export function sessionCache(i: {
  reading?: (Pick<StatuslineReading, "prompt_cache"> & { at?: string | null }) | null;
  lastEndTurnTs?: number | null;
  ttlMs?: number | null;
  now: number;
}): SessionCache | null {
  const lastMs = i.lastEndTurnTs && i.lastEndTurnTs > 0 ? i.lastEndTurnTs : null;
  // Review 2026-10-27: a report from before the last turn ended (its "cold", or its earlier expiry)
  // is older than the turn's own refresh; then the clock decides. 2 s of slack for the two clocks.
  const readAt = i.reading?.at ? Date.parse(i.reading.at) : NaN;
  const reportCurrent = lastMs === null || !Number.isFinite(readAt) || readAt >= lastMs - 2000;
  const pc = reportCurrent ? i.reading?.prompt_cache : undefined;
  const ccUntil = pc?.expires_at ? Date.parse(pc.expires_at) : NaN;
  let untilMs: number | null;
  let source: SessionCache["source"];
  if (pc && pc.caching_observed && pc.warm === false) {
    return { kind: "cold", untilMs: null, lastMs, source: "cc" };
  } else if (pc?.warm === true && Number.isFinite(ccUntil)) {
    untilMs = ccUntil;
    source = "cc";
  } else if (lastMs !== null) {
    untilMs = lastMs + (i.ttlMs && i.ttlMs > 0 ? i.ttlMs : DEFAULT_CACHE_TTL_MS);
    source = "clock";
  } else {
    return null;
  }
  const left = untilMs - i.now;
  const kind: CacheKind = left <= 0 ? "cold" : left <= CACHE_ENDING_MS ? "ending" : "warm";
  return { kind, untilMs, lastMs, source };
}

/** The row's words: "18m · warm" / "52m · warm" (ending) / "3h 05m · cold"; no age when unknown. */
export function cacheLabel(c: SessionCache, now: number): string {
  const word = c.kind === "cold" ? "cold" : "warm";
  return c.lastMs === null ? word : `${compactDuration(now - c.lastMs)} · ${word}`;
}

/** The row's tooltip line: the last message and until when the cache holds. */
export function cacheTitle(c: SessionCache, now: number): string {
  const last = c.lastMs === null ? "" : `Last message ${compactDuration(now - c.lastMs)} ago. `;
  const by = c.source === "cc" ? " (Claude Code's report)" : "";
  if (c.kind === "cold") {
    const since = c.untilMs === null ? "" : ` since ${clockOf(c.untilMs)}`;
    return `${last}Prompt cache cold${since}${by} - the next message re-reads the whole context.`;
  }
  return `${last}Prompt cache warm until ${clockOf(c.untilMs!)}${by} - a message before then reuses it.`;
}
