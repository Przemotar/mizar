// B297 (docs/statusline-feed/SPEC.md): the latest statusline reading per session, and the history
// of limit figures across sessions that the 5-hour pace projection is computed from. Fed by the
// `lc-statusline` push and by the quota poll's fallback list (`use-usage-quota.ts`); read by the
// pane statusline (its own session's reading) and the top bar (the account's limits, B370).

import { create } from "zustand";
import type { StatuslineReading } from "@/lib/ipc/statusline-feed";
import type { RateLimitsPayload } from "@/lib/ipc/usage";

/** One limit observation: what Claude Code's headers said, and when. */
export interface LimitsSample {
  /** ms epoch of the reading's `at`. */
  atMs: number;
  five: number | null;
  seven: number | null;
  /** B382: ms epoch of the 5-hour window's reset the figure belongs to (absent = not reported). */
  fiveResetMs?: number | null;
  /** B387: the session that wrote it and that session's cost then; an unchanged cost = no API call
   *  since its previous reading, so the same (possibly old) figure again. */
  session?: string;
  cost?: number | null;
}

/** History kept, in ms: a 5-hour window fits with room; older samples cannot inform the pace. */
export const HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000;

interface StatuslineFeedState {
  bySession: Record<string, StatuslineReading>;
  /** Oldest first, deduplicated by `atMs`, trimmed to `HISTORY_WINDOW_MS`. */
  limitsHistory: LimitsSample[];
  ingest: (reading: StatuslineReading, nowMs?: number) => void;
  ingestAll: (readings: StatuslineReading[], nowMs?: number) => void;
  /** B381: the signed-in account the usage poll last named (null = not known yet). */
  accountId: string | null;
  /** B381: each session's limit figures at the moment the account changed. A reading that still
   *  carries them has made no API call since - its figures are the old account's. */
  switchSnapshot: Record<string, string> | null;
  /** B386: until this instant (ms), a session first seen joins switchSnapshot with its first
   *  reading - set when the switch was made while Mizar was closed, as its readings arrive. */
  switchLazyUntil: number | null;
  noteAccount: (accountId: string | null | undefined, nowMs?: number) => void;
}

/** B386: where the last account id seen is kept, so a switch made while Mizar was closed is a switch. */
export const LAST_ACCOUNT_KEY = "claude-launcher:last-account-id";
/** B386: how long after a switch found at start the sessions' first readings count as the old
 *  account's until they change (the first polls load every session's file). */
export const START_SWITCH_LAZY_MS = 120_000;

function storedAccount(): string | null {
  try {
    return window.localStorage.getItem(LAST_ACCOUNT_KEY);
  } catch {
    return null;
  }
}
function storeAccount(id: string): void {
  try {
    window.localStorage.setItem(LAST_ACCOUNT_KEY, id);
  } catch {
    /* no storage: a switch while closed goes unnoticed, as before */
  }
}

/** B386: during a start switch's lazy window, a session not in the snapshot joins it with this reading. */
function withLazy(
  snapshot: Record<string, string> | null,
  lazyUntil: number | null,
  r: StatuslineReading,
  nowMs: number,
): Record<string, string> | null {
  if (!snapshot || lazyUntil === null || nowMs > lazyUntil || r.session_uuid in snapshot) return snapshot;
  return { ...snapshot, [r.session_uuid]: limitSignature(r) };
}

/** B381: a reading's limit figures as one comparable string. */
export function limitSignature(r: StatuslineReading): string {
  const f = r.rate_limits?.five_hour;
  const w = r.rate_limits?.seven_day;
  return JSON.stringify([f?.pct ?? null, f?.resets_at ?? null, w?.pct ?? null, w?.resets_at ?? null]);
}

/** B381: does this reading still carry the figures it had when the account changed? Pure. */
export function fromBeforeSwitch(snapshot: Record<string, string> | null | undefined, r: StatuslineReading): boolean {
  return !!snapshot && snapshot[r.session_uuid] === limitSignature(r);
}

function sampleOf(r: StatuslineReading): LimitsSample | null {
  if (beforeFirstCall(r)) return null; // B768: no response's figure
  const five = r.rate_limits?.five_hour?.pct ?? null;
  const seven = r.rate_limits?.seven_day?.pct ?? null;
  if (five === null && seven === null) return null;
  const atMs = Date.parse(r.at);
  if (!Number.isFinite(atMs)) return null;
  const reset = r.rate_limits?.five_hour?.resets_at ? Date.parse(r.rate_limits.five_hour.resets_at) : NaN;
  return {
    atMs,
    five,
    seven,
    fiveResetMs: Number.isFinite(reset) ? reset : null,
    session: r.session_uuid,
    ...(typeof r.cost_usd === "number" ? { cost: r.cost_usd } : {}),
  };
}

/** The first index of `history` (oldest first) at or after `atMs`. */
function indexFrom(history: readonly LimitsSample[], atMs: number): number {
  let lo = 0;
  let hi = history.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (history[mid]!.atMs < atMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Pure: the next history after these readings, in one pass. A repeated instant is the same sample;
 * a reading older than the window never enters (the poll hands over every session's file, most of
 * them days old: each used to be dropped and put back with a filter and a sort of the whole day,
 * half a second on the main thread every minute). Nothing new and nothing to trim = the same array.
 */
export function appendSamples(history: LimitsSample[], readings: readonly StatuslineReading[], nowMs: number): LimitsSample[] {
  const floor = nowMs - HISTORY_WINDOW_MS;
  const fresh = new Map<number, LimitsSample>();
  for (const r of readings) {
    const s = sampleOf(r);
    if (!s || s.atMs < floor || fresh.has(s.atMs)) continue;
    if (history[indexFrom(history, s.atMs)]?.atMs !== s.atMs) fresh.set(s.atMs, s);
  }
  const from = indexFrom(history, floor);
  if (fresh.size === 0) return from === 0 ? history : history.slice(from);
  const added = [...fresh.values()].sort((a, b) => a.atMs - b.atMs);
  // Only the stretch the new samples reach into is sorted; a push lands at the end.
  const at = Math.max(from, indexFrom(history, added[0]!.atMs));
  const tail = [...history.slice(at), ...added].sort((a, b) => a.atMs - b.atMs);
  return history.slice(from, at).concat(tail);
}

/** Pure: a reading replaces the session's previous one unless it is older (a late poll result).
 *  B299 (6): the same instant again (the poll re-reading an unchanged file) keeps the previous
 *  object, so the pane's selector does not re-render, unless it has since turned stale. */
export function mergeReading(
  bySession: Record<string, StatuslineReading>,
  r: StatuslineReading,
): Record<string, StatuslineReading> {
  const prev = bySession[r.session_uuid];
  if (prev && prev.at > r.at) return bySession;
  if (prev && prev.at === r.at && prev.stale === r.stale) return bySession;
  // B768: the figures' own instant survives a redraw that repeats them (B370: every idle session
  // rewrites its file with its last response's figures, so a write's `at` is not the figure's).
  const same = prev && limitSignature(prev) === limitSignature(r) && prev.cost_usd === r.cost_usd;
  const figure_at = same ? (prev.figure_at ?? prev.at) : r.at;
  return { ...bySession, [r.session_uuid]: { ...r, figure_at } };
}

/** B768 (his report 2.12, Mac): a reading written before the session's first API call (no cost,
 *  nothing measured) carries whatever Claude Code had at start, not a response's headers; measured:
 *  5h 0 % and 7d 0 % with a 7d reset of neither of his accounts. Its limits are no figure. Pure. */
function beforeFirstCall(r: StatuslineReading): boolean {
  // Absent fields are unknown, not zero (SPEC): only a reading that SAYS cost 0 and nothing measured.
  return r.cost_usd === 0 && r.context_window?.measured === false && !r.context_window.total_input;
}

/** B370: two resets this close are the same window (Claude Code's are whole epoch seconds). */
export const SAME_WINDOW_MS = 60_000;

type LimitKey = "five_hour" | "seven_day";

/**
 * B370: the reading that knows the account's figure for one window best. Every open session
 * rewrites its statusline file on its own redraws, carrying the figure from ITS last API response,
 * so the newest file is not the newest figure (measured 2026-10-26: six sessions wrote within 21 s
 * with 7d 45, 45, 45, 44, 33 and 31 %; the gauge followed whichever wrote last and flipped). Within
 * one window usage only grows: the highest figure wins, then the newest write.
 * B768 (his word 2.12, two accounts: "it should take the last one"): two different open windows
 * are two accounts (or a reset Anthropic granted); the NEWEST figure wins (`figure_at`, the instant
 * the session's figures last changed, so a redraw repeating an old figure does not make it new),
 * no longer the later reset. A reading from before its session's first API call is no figure. A window whose reset has passed holds no current figure and is skipped; so is a figure
 * without a reset in a stale reading (nothing would ever expire it).
 * mizar-7d-stale (his report 27.11): a live reading beats a stale one first. "Usage only grows" does
 * not hold across a reset Anthropic grants inside the window: a closed session's day-old 98 % beat
 * a live session's 37 % in the same 7-day window and the gauge showed the old figure as current.
 */
function bestFor(readings: StatuslineReading[], key: LimitKey, nowMs: number): StatuslineReading | null {
  let best: StatuslineReading | null = null;
  let bestReset = -Infinity;
  for (const r of readings) {
    const w = r.rate_limits?.[key];
    if (w?.pct == null || beforeFirstCall(r)) continue;
    const parsed = w.resets_at ? Date.parse(w.resets_at) : NaN;
    const reset = Number.isFinite(parsed) ? parsed : -Infinity;
    if (reset === -Infinity ? r.stale : reset <= nowMs) continue;
    if (best && Boolean(r.stale) !== Boolean(best.stale)) {
      if (r.stale) continue; // a live figure is never replaced by a closed session's
      best = r;
      bestReset = reset;
      continue;
    }
    if (best) {
      const bestPct = best.rate_limits[key].pct as number;
      const same =
        reset === bestReset || (reset !== -Infinity && bestReset !== -Infinity && Math.abs(reset - bestReset) <= SAME_WINDOW_MS);
      if (same) {
        if (w.pct < bestPct || (w.pct === bestPct && r.at <= best.at)) continue;
      } else if ((r.figure_at ?? r.at) <= (best.figure_at ?? best.at)) {
        continue;
      }
    }
    best = r;
    bestReset = reset;
  }
  return best;
}

/** A stale reading before a live one, else the older write. */
function staler(a: StatuslineReading, b: StatuslineReading): StatuslineReading {
  if (a.stale !== b.stale) return a.stale ? a : b;
  return a.at <= b.at ? a : b;
}

/**
 * B370: the account's 5h / 7d figures from every session's reading (account-wide numbers), chosen
 * per window by `bestFor`. The freshness (`at`, age, `stale`, session) is that of the STALER of the
 * readings that supplied a figure: a closed session's figure keeps ranking below the usage endpoint
 * (s847) and is never shown as live because the other window came from a live session. Null when no
 * reading has a current figure.
 */
export function accountLimits(
  bySession: Record<string, StatuslineReading>,
  nowMs: number = Date.now(),
  switchSnapshot: Record<string, string> | null = null,
): RateLimitsPayload | null {
  // B381: after an account switch, a session that has made no API call since still writes the old
  // account's figures (B370: each file carries its own last response); those are not this account's.
  const all = Object.values(bySession).filter((r) => !fromBeforeSwitch(switchSnapshot, r));
  const five = bestFor(all, "five_hour", nowMs);
  const seven = bestFor(all, "seven_day", nowMs);
  const head = five && seven ? staler(five, seven) : (five ?? seven);
  if (!head) return null;
  return {
    at: head.at,
    age_seconds: head.age_seconds,
    stale: head.stale,
    five_hour_pct: five?.rate_limits.five_hour.pct ?? null,
    five_hour_resets_at: five?.rate_limits.five_hour.resets_at ?? null,
    seven_day_pct: seven?.rate_limits.seven_day.pct ?? null,
    seven_day_resets_at: seven?.rate_limits.seven_day.resets_at ?? null,
    session_uuid: head.session_uuid,
  };
}

export const useStatuslineFeedStore = create<StatuslineFeedState>((set) => ({
  bySession: {},
  limitsHistory: [],
  accountId: null,
  switchSnapshot: null,
  switchLazyUntil: null,
  ingest: (reading, nowMs = Date.now()) =>
    set((s) => {
      const switchSnapshot = withLazy(s.switchSnapshot, s.switchLazyUntil, reading, nowMs);
      return {
        bySession: mergeReading(s.bySession, reading),
        limitsHistory: fromBeforeSwitch(switchSnapshot, reading) ? s.limitsHistory : appendSamples(s.limitsHistory, [reading], nowMs),
        ...(switchSnapshot !== s.switchSnapshot ? { switchSnapshot } : {}),
      };
    }),
  ingestAll: (readings, nowMs = Date.now()) =>
    set((s) => {
      let bySession = s.bySession;
      const current: StatuslineReading[] = [];
      let switchSnapshot = s.switchSnapshot;
      for (const r of readings) {
        switchSnapshot = withLazy(switchSnapshot, s.switchLazyUntil, r, nowMs);
        bySession = mergeReading(bySession, r);
        if (!fromBeforeSwitch(switchSnapshot, r)) current.push(r);
      }
      return { bySession, limitsHistory: appendSamples(s.limitsHistory, current, nowMs), ...(switchSnapshot !== s.switchSnapshot ? { switchSnapshot } : {}) };
    }),
  // B381: a new account id after a known one is a switch: snapshot every session's figures and drop
  // the pace history (it was the old account's). B386: the first id of a run is compared with the
  // last one stored, so a switch made while Mizar was closed counts too; the sessions whose readings
  // have not arrived yet join the snapshot with their first one (START_SWITCH_LAZY_MS).
  noteAccount: (accountId, nowMs = Date.now()) =>
    set((s) => {
      if (!accountId || accountId === s.accountId) return s;
      const before = s.accountId ?? storedAccount();
      storeAccount(accountId);
      if (before === null || before === accountId) return { accountId };
      const switchSnapshot: Record<string, string> = {};
      for (const r of Object.values(s.bySession)) switchSnapshot[r.session_uuid] = limitSignature(r);
      const atStart = s.accountId === null;
      return { accountId, switchSnapshot, limitsHistory: [], switchLazyUntil: atStart ? nowMs + START_SWITCH_LAZY_MS : null };
    }),
}));

/** The pane's own session reading, or null. */
export function useSessionReading(sessionUuid: string | null | undefined): StatuslineReading | null {
  return useStatuslineFeedStore((s) => (sessionUuid ? (s.bySession[sessionUuid] ?? null) : null));
}
