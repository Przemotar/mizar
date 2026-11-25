// T1769 point 7 (owner, s845 16:04, screenshot) — the session header card still said "Fable with
// medium effort · Claude Max" after `/model claude-opus-5` had switched the session in place, while
// the statusline two rows below already said Opus 5. The banner read the SPAWN's `system.init`
// model (and `tab.session.model`), neither of which a mid-session `/model` touches.
//
// The truth is already derived, once, in `PaneStatusline`: L14 point 2's rule — the newest
// assistant record's `message.model`, plus the `/model` invocation + stdout pair that confirms the
// command applied. Re-deriving it in the banner would be a second reading of the same events that
// can disagree with the first; this store publishes the ONE derivation instead.
//
// One writer (PaneStatusline), one reader (StreamView's ClaudeBanner), keyed by session id and
// cleared when the session goes (the recurring per-session-cache leak class).

import { create } from "zustand";

/** Where a pane's effort reading came from (B101 added `spawn`: the `--effort` a launch passed). */
export type PaneEffortSource = "transcript" | "override" | "spawn" | "cc-setting" | "unknown";

export interface LiveModel {
  /** The model the statusline chip names for this session (aliases resolved, T1898), or null when
   *  the chip shows a dash. */
  model: string | null;
  /** T1898: true when a reply confirmed `model`; false = the launch intent or Claude Code's
   *  default, which the card marks `~` like the chip. */
  modelObserved: boolean;
  /** The effort the newest assistant turn answered at, or null. */
  effort: string | null;
  /** Where `effort` came from, for the banner's tooltip: a reply, the pane's override, the spawn's
   *  `--effort` (B101), Claude Code's own setting, or nothing at all. */
  effortSource: PaneEffortSource;
  /** B250 A17: the model the main loop is set to - Claude Code's `system.init`, a confirmed
   *  `/model`, its own fallback - or null when none of those was seen (the PTY transport has no
   *  init). Never the model of the newest reply (plan mode may answer on a planning model). */
  mainModel?: string | null;
  /** B250 A17: the first model a reply confirmed in this session - the welcome block's model when
   *  nothing set one (`mainModel`). Kept by the store; the writer does not send it. */
  startModel?: string | null;
}

/**
 * B250 A17 (QA run C15): the welcome block names the session's model as Claude Code's own welcome
 * block does - the one it started on, or the one `/model` (or Claude Code's fallback) set since -
 * never the planning model that answers in plan mode. The status line below it still names the
 * model of the newest reply (`model`), which is what runs now.
 */
export function bannerModel(live: LiveModel | null | undefined): string | null {
  if (!live) return null;
  const known = (m: string | null | undefined) => (m && m !== "?" ? m : null);
  return known(live.mainModel) ?? known(live.startModel) ?? known(live.model);
}

interface LiveModelState {
  bySession: Record<string, LiveModel>;
  setLiveModel: (sessionId: string, live: LiveModel) => void;
  clearSession: (sessionId: string) => void;
  clearAll: () => void;
}

const same = (a: LiveModel | undefined, b: LiveModel) =>
  !!a &&
  a.model === b.model &&
  a.modelObserved === b.modelObserved &&
  a.effort === b.effort &&
  a.effortSource === b.effortSource &&
  (a.mainModel ?? null) === (b.mainModel ?? null) &&
  (a.startModel ?? null) === (b.startModel ?? null);

export const useLiveModelStore = create<LiveModelState>((set) => ({
  bySession: {},
  setLiveModel: (sessionId, live) =>
    set((s) => {
      // The writer runs on every statusline recompute (every stream event); an unchanged value
      // must not wake the banner.
      // B250 A17: the first confirmed model stays the session's start model.
      const prev = s.bySession[sessionId];
      const startModel = prev?.startModel ?? (live.modelObserved && live.model && live.model !== "?" ? live.model : null);
      const next: LiveModel = { ...live, startModel };
      if (same(prev, next)) return s;
      return { bySession: { ...s.bySession, [sessionId]: next } };
    }),
  clearSession: (sessionId) =>
    set((s) => {
      if (!(sessionId in s.bySession)) return s;
      const next = { ...s.bySession };
      delete next[sessionId];
      return { bySession: next };
    }),
  clearAll: () => set({ bySession: {} }),
}));

/** One session's live model, or null when nothing has been observed yet (the caller then keeps
 *  whatever the spawn told it). Selects a single stable entry, never a derived object. */
export function useLiveModel(sessionId: string | undefined): LiveModel | null {
  return useLiveModelStore((s) => (sessionId ? (s.bySession[sessionId] ?? null) : null));
}
