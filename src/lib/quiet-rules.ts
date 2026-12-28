// B433 (the maintainer's pick 2026-11-02, variant 2): per-project quiet rules, set in the project row's menu
// (Notifications) and from a toast's "Quiet <project> for 1 h". A rule silences toasts and sounds
// only: the pane's glow, the sidebar's warmth and the title count stay (what waits stays lit until
// picked up, DESIGN 3b). Kept per project id in the browser's storage, like the other attention
// settings (`cl-attention-v2`).

import { create } from "zustand";
import type { AttentionEvent } from "@/lib/attention";

/** "all" = as today; "asks" = only questions / permissions speak; "silent" = nothing speaks;
 *  "muted" (B934, D0101) = the project is run elsewhere (from his phone): its sessions wait in the
 *  list's Muted row and only a question speaks or lights a row.
 *  `until` (ms epoch) makes "silent" end on its own ("Silent for 1 hour"). */
export interface QuietRule {
  mode: "all" | "asks" | "silent" | "muted";
  until?: number;
}

export const QUIET_HOUR_MS = 60 * 60 * 1000;

/** The rule in force at `now`: a timed rule past its end is "all" again - and so is one that ends
 *  more than an hour ahead (only "Silent for 1 hour" sets an end: the clock moved back, and an
 *  unbounded silence must not come of it). */
export function activeRule(rule: QuietRule | undefined, now: number): QuietRule {
  if (!rule || rule.mode === "all") return { mode: "all" };
  if (rule.until !== undefined && (rule.until <= now || rule.until - now > QUIET_HOUR_MS)) return { mode: "all" };
  return rule;
}

/** Does this project's rule keep this event from making a toast or a sound? The 5-hour quota is
 *  the app speaking about every session, not one project: no project rule silences it. "Asks
 *  only" keeps the events that need him to act (a question / permission, an error). */
export function quietSilences(rule: QuietRule | undefined, event: AttentionEvent, now: number): boolean {
  if (event === "quota") return false;
  const r = activeRule(rule, now);
  if (r.mode === "silent") return true;
  if (r.mode === "muted") return event !== "decision";
  if (r.mode === "asks") return event === "turn_done" || event === "worker_done";
  return false;
}

/** The row's mark: none for "all"; a bell for "asks"; a crossed bell, with the minutes left for a
 *  timed one. */
export function quietMark(rule: QuietRule | undefined, now: number): { icon: "bell" | "bellOff"; left: string | null; title: string } | null {
  const r = activeRule(rule, now);
  if (r.mode === "all") return null;
  if (r.mode === "muted") return { icon: "bellOff", left: null, title: "Muted: its sessions light only for a question" };
  if (r.mode === "asks") return { icon: "bell", left: null, title: "Notifications: only when it asks" };
  if (r.until === undefined) return { icon: "bellOff", left: null, title: "Notifications: silent" };
  const left = minutesLeft(r.until, now);
  return { icon: "bellOff", left: `${left}m`, title: `Notifications: silent for ${left} more minute${left === 1 ? "" : "s"}` };
}

/** Whole minutes left, rounded up (59:30 left reads "60m", the last seconds "1m"). */
export function minutesLeft(until: number, now: number): number {
  return Math.max(1, Math.ceil((until - now) / 60_000));
}

/** Is this project muted (B934)? */
export const isMuted = (rule: QuietRule | undefined): boolean => rule?.mode === "muted";

const KEY = "cl-quiet-rules-v1";

function load(): Record<string, QuietRule> {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, QuietRule>;
    const out: Record<string, QuietRule> = {};
    for (const [id, r] of Object.entries(parsed ?? {})) {
      if (r && (r.mode === "asks" || r.mode === "silent" || r.mode === "muted")) out[id] = typeof r.until === "number" ? { mode: r.mode, until: r.until } : { mode: r.mode };
    }
    return out;
  } catch {
    return {};
  }
}

interface QuietState {
  byProject: Record<string, QuietRule>;
  setRule: (projectId: string, rule: QuietRule) => void;
}

export const useQuietRulesStore = create<QuietState>((set) => ({
  byProject: load(),
  setRule: (projectId, rule) =>
    set((s) => {
      const next = { ...s.byProject };
      if (rule.mode === "all") delete next[projectId];
      else next[projectId] = rule;
      try {
        window.localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable: the rule holds for this run */
      }
      return { byProject: next };
    }),
}));

// A rule set in another window (a pop-out) reaches this one through the storage event.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) useQuietRulesStore.setState({ byProject: load() });
  });
}

/** "Quiet <project> for 1 h" (the menu's "Silent for 1 hour", a toast's button). */
export function quietForAnHour(projectId: string, now = Date.now()): void {
  useQuietRulesStore.getState().setRule(projectId, { mode: "silent", until: now + QUIET_HOUR_MS });
}
