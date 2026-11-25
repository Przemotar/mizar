// s790 — what Claude Code itself reports for a session, per session.
//
// The pane statusline used to re-derive every figure from the transcript and therefore disagreed
// with the terminal running two pixels away: `~auto / effort auto / ctx 0% / cr 0` against CC's own
// `opus-5 @high · 5h 7% · 7d 48%/57%`. Rate limits in particular are not derivable at all — they
// only exist in the payload CC pipes to its statusline command, which is why the pane hardcoded
// them to null.
//
// PtyLiveStatus already keeps the buffer that payload is rendered into, so it parses the line and
// publishes it here; PaneStatusline reads it and prefers it over anything it derived itself.
//
// A STORE rather than a 28th untyped `window` CustomEvent: the audit flagged the DOM event bus as
// the app's real coupling pain (27 event names, ~19 listener sites in App.tsx alone) and named
// moving same-window state into Zustand as the fix. This is that direction, not against it.
//
// Bug-class guard (audit, recurring class 5 — per-session caches never released): entries are keyed
// by session id and MUST be cleared when a session closes, or the map grows for the process
// lifetime.

import { create } from "zustand";
import type { CcStatus } from "@/lib/cc-statusline";

interface CcStatusState {
  bySession: Record<string, CcStatus>;
  /** Publish the newest parse for a session. */
  setStatus: (sessionId: string, status: CcStatus) => void;
  /** Drop one session's entry (call from closeTab / on session id change). */
  clearSession: (sessionId: string) => void;
  /** Drop everything (used by tests and a full reset). */
  clearAll: () => void;
}

export const useCcStatusStore = create<CcStatusState>((set) => ({
  bySession: {},
  setStatus: (sessionId, status) =>
    set((s) => ({ bySession: { ...s.bySession, [sessionId]: status } })),
  clearSession: (sessionId) =>
    set((s) => {
      if (!(sessionId in s.bySession)) return s;
      const next = { ...s.bySession };
      delete next[sessionId];
      return { bySession: next };
    }),
  clearAll: () => set({ bySession: {} }),
}));

/**
 * Read one session's status. Returns `null` when nothing has been parsed yet — the caller then
 * keeps whatever it derived itself rather than blanking a usable reading.
 *
 * Selects a single entry (a stable reference) instead of deriving an object, because a Zustand v5
 * selector that builds a fresh object each call is read as a changed snapshot and loops the render.
 */
export function useCcStatus(sessionId: string | undefined): CcStatus | null {
  return useCcStatusStore((s) => (sessionId ? (s.bySession[sessionId] ?? null) : null));
}
