// B217 (owner 2026-10-18, SPEC § 3 and § 8): which pane is warm - "something new waits for you".
//
//   Moving = working. Warm = something new waits for you. Plain = yours to pick up whenever.
//
// Warm only for what he has not picked up yet:
//  - question (a question / permission menu is up): warm until answered, EXCEPT while it is the pane
//    he is in (the active pane of a focused window); left unanswered it is warm again at the settled
//    level, without the arrival;
//  - your turn (the turn finished, he has not looked since): warm until he clicks in (isUnseen /
//    noteSeen, already folded into the attention state); then plain until the next turn ends.
// B241 (owner 2026-10-19, docs/redesign/b241/SPEC.md: "it must stand out until I either scroll there
// or click the input; I would not lower the side light over time"): a wait never fades - level 1 for
// both kinds, in every pane, the one he is in included (B217's exception for the active pane is gone;
// "seen" is now a scroll, press or key inside the pane, lib/seen-tracking). The arrival is only the
// 180 ms fade in, with the same gates (worked more than 20 s, not the pane he is in, no arrival in the
// last minute, motion on); without motion the pane is simply warm.
//
// Pure: the per-tab tracking (start of the working stretch, the wait's identity, the last arrival)
// is a value passed in and returned (`stepWarmTrack`), so every rule is a unit test. PaneShell keeps
// one track per tab in a module map (paneSignalStore), which survives re-renders, not restarts.

import type { AttentionState } from "@/lib/attention-state";

export type WarmKind = "question" | "your-turn";
/** `data-warm` on the pane root: absent = plain. */
export type WarmPhase = "arrive" | "settled";

export const WARM_SETTLE: Record<WarmKind, number> = { question: 1, "your-turn": 1 };
export const WARM_PEAK = 1;
/** The arrival: the fade in only (B241: no hold, no ease down). */
const ARRIVAL_FADE_MS = 180;
/** How long `data-warm="arrive"` holds. */
export const ARRIVAL_MS = ARRIVAL_FADE_MS;
/** The gates: a working stretch longer than this, and no arrival in the last minute. */
export const ARRIVAL_MIN_WORK_MS = 20_000;
export const ARRIVAL_MIN_GAP_MS = 60_000;

/** The wait he has not picked up yet, BEFORE the "he is in this pane" exception: a question while
 *  the menu is up, your turn while unseen. Null = nothing new waits. */
export function rawWarmKind(a: AttentionState): WarmKind | null {
  if (a.why === "decision") return "question";
  if (a.why === "your-turn") return "your-turn";
  return null;
}

export interface WarmthInput {
  attention: AttentionState;
  /** The pane is the grid's active pane. */
  active: boolean;
  /** The launcher window has focus. */
  windowFocused: boolean;
  /** When the current arrival began (ms), 0 = none. */
  arrivalAt: number;
  /** How long this arrival's "arrive" phase holds (ARRIVAL_MS). */
  arrivalMs?: number;
  now: number;
}

export interface Warmth {
  kind: WarmKind | null;
  /** 0 = plain; the settled level; 1.0 during an arrival. */
  level: number;
  phase: WarmPhase | null;
  /** The settled level for `--warm-settle` (0 when plain). */
  settle: number;
}

const PLAIN: Warmth = { kind: null, level: 0, phase: null, settle: 0 };

/** He is in the pane: the active pane of a focused window. */
export function inPane(active: boolean, windowFocused: boolean): boolean {
  return active && windowFocused;
}

export function warmth(i: WarmthInput): Warmth {
  const kind = rawWarmKind(i.attention);
  if (!kind) return PLAIN;
  // B241: the pane he is in is warm too - a seen your turn is already "quiet" in the attention
  // state, a question stays warm until answered
  const settle = WARM_SETTLE[kind];
  const arriving = i.arrivalAt > 0 && i.now - i.arrivalAt < (i.arrivalMs ?? ARRIVAL_MS);
  return arriving ? { kind, level: WARM_PEAK, phase: "arrive", settle } : { kind, level: settle, phase: "settled", settle };
}

export interface ArrivalInput {
  /** He is in the pane (active pane, focused window). */
  active: boolean;
  /** The working stretch before the wait began (ms). */
  workedMs: number;
  /** When the last arrival began (ms), 0 = never. */
  lastArrivalAt: number;
  /** Motion is on (no OS reduced motion, the app's Motion not Off). */
  motion: boolean;
  now: number;
}

/** SPEC § 8, literally: `!active && workedMs > 20_000 && now - lastArrival > 60_000 && motion`. */
export function shouldPlayArrival(i: ArrivalInput): boolean {
  return !i.active && i.workedMs > ARRIVAL_MIN_WORK_MS && i.now - i.lastArrivalAt > ARRIVAL_MIN_GAP_MS && i.motion;
}

/** The arrival a new wait gets: the fade with motion on; none otherwise (straight to warm). */
export function arrivalFor(i: ArrivalInput): { ms: number } | null {
  return shouldPlayArrival(i) ? { ms: ARRIVAL_MS } : null;
}

/** One pane's tracking between renders. */
export interface WarmTrack {
  /** When the current working stretch began (ms), 0 = not working. */
  workStart: number;
  /** The length of the last finished working stretch, not yet spent on a wait (ms). */
  workedMs: number;
  /** The wait last seen (raw, before the "in this pane" exception), null = none. */
  waitKind: WarmKind | null;
  /** The current arrival (ms), 0 = none; its "arrive" length. */
  arrivalAt: number;
  arrivalMs: number;
  /** When the last arrival began (ms), 0 = never. */
  lastArrivalAt: number;
}

export const EMPTY_TRACK: WarmTrack = { workStart: 0, workedMs: 0, waitKind: null, arrivalAt: 0, arrivalMs: 0, lastArrivalAt: 0 };

export interface TrackInput {
  attention: AttentionState;
  active: boolean;
  windowFocused: boolean;
  motion: boolean;
  now: number;
}

/**
 * Advance one pane's track on a render:
 *  - working: the stretch starts at the turn's own clock (attention age) or now;
 *  - the stretch ends: its length is kept for the next wait;
 *  - a NEW wait (the raw kind changes to a question / your turn): decide its arrival once, from the
 *    stretch before it, then spend the stretch (a later wait with no work between gets none);
 *  - he is in the pane: any running arrival is cancelled, so leaving an unanswered question brings
 *    it back settled, never a second arrival.
 */
export function stepWarmTrack(prev: WarmTrack, i: TrackInput): WarmTrack {
  const t: WarmTrack = { ...prev };
  if (i.attention.kind === "working") {
    if (t.workStart === 0) t.workStart = i.attention.ageMs !== null ? i.now - i.attention.ageMs : i.now;
  } else if (t.workStart > 0) {
    t.workedMs = Math.max(0, i.now - t.workStart);
    t.workStart = 0;
  }
  const kind = rawWarmKind(i.attention);
  const here = inPane(i.active, i.windowFocused);
  if (kind !== t.waitKind) {
    t.waitKind = kind;
    t.arrivalAt = 0;
    t.arrivalMs = 0;
    if (kind) {
      const a = arrivalFor({ active: here, workedMs: t.workedMs, lastArrivalAt: t.lastArrivalAt, motion: i.motion, now: i.now });
      if (a) {
        t.arrivalAt = i.now;
        t.arrivalMs = a.ms;
        t.lastArrivalAt = i.now;
      }
      t.workedMs = 0;
    }
  }
  if (here && t.arrivalAt > 0) {
    t.arrivalAt = 0;
    t.arrivalMs = 0;
  }
  return t;
}

/** The pane root's attributes for the CSS (stage 2): `data-warm`, `data-warm-kind`, `--warm-settle`. */
export function warmAttrs(w: Warmth): {
  "data-warm"?: WarmPhase;
  "data-warm-kind"?: WarmKind;
  style: Record<string, string>;
} {
  if (!w.phase || !w.kind) return { style: {} };
  return { "data-warm": w.phase, "data-warm-kind": w.kind, style: { "--warm-settle": String(w.settle) } };
}
