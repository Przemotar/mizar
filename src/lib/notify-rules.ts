// B629 (T3 plan, his pick 2026-11-24: variant 2, "every turn end, gated"; the picked mockup):
// when a pane's event becomes a notification. Every finished turn still notifies, with the two
// false ones removed:
//  - never on a first sighting: a session this pane only ever saw finished (the app's start, a take
//    over, a resumed history) says nothing - it shows "ready", never "done";
//  - a grace before a turn counts as done: a subagent or a background job often wakes the session
//    again for a moment (T3 #31087), so the turn end is held and dropped if the turn goes on.
// A subagent's report is not a notification of its own by default (its parent's turn picks it up).
// Pure; the pane hook (use-pane-attention.ts) holds the refs and the timers.

import type { AttentionEvent } from "@/lib/attention";
import type { PaneActivity } from "@/stores/paneActivityStore";

/** The waits Settings offers before a turn counts as done. */
export const GRACE_OPTIONS_MS = [2000, 5000, 10000] as const;
export const DEFAULT_GRACE_MS = 5000;

/** Which events notify (Settings > Notifications > "Notify me when"). The quota line always does. */
export type NotifyOn = Record<Exclude<AttentionEvent, "quota">, boolean>;
export const DEFAULT_NOTIFY_ON: NotifyOn = { decision: true, turn_done: true, error: true, worker_done: false };

export function eventNotifies(event: AttentionEvent, on: NotifyOn): boolean {
  return event === "quota" ? true : on[event];
}

/**
 * Has this pane seen the session do something since it mounted? A turn end is news only then:
 * a turn that ran (activity newer than the last end) or a message he sent, after the mount. A
 * session first seen finished - the app's start, a take over, a resumed history - is not.
 */
export function sawLiveWork(a: PaneActivity | undefined, mountedAt: number): boolean {
  if (!a) return false;
  if (a.lastUserInputTs > mountedAt) return true;
  return a.lastActivityTs > a.lastEndTurnTs && a.lastActivityTs > mountedAt;
}

/**
 * After the grace: is the turn that ended at `endTs` still over? Not when a later end replaced it,
 * when activity came after it (a subagent or a background job woke the session), or when a
 * subagent it started still runs (its report will wake the session; his turn comes after it).
 */
export function turnStillEnded(endTs: number, a: PaneActivity | undefined): boolean {
  if (!a) return false;
  if (a.lastEndTurnTs !== endTs) return false;
  if (a.lastActivityTs > endTs) return false;
  return (a.backgroundAgents ?? 0) === 0;
}

/**
 * B629 variant 2, b: Mizar in front and the session not on screen (its pane minimized, or another
 * pane soloed) - a small in-app notice instead of a system notification. A pane in the grid gets
 * none: its dot changes where he is looking.
 */
export function inAppNotice(c: { windowFocused: boolean; paneOnScreen: boolean; event: AttentionEvent; enabled: boolean }): boolean {
  if (!c.enabled || !c.windowFocused || c.paneOnScreen) return false;
  return c.event === "turn_done" || c.event === "decision" || c.event === "error";
}
