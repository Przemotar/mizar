// B425 - the pane's "Claude Code is showing a screen this view cannot read" note, per session.
//
// One writer (`PtyLiveStatus`, which holds the hidden terminal and runs the readers), one reader
// (`UnreadScreenNote` in the pane's footer). Keyed by session id and cleared when the session's
// terminal goes (the per-session-cache leak class, as `ptyAgentsStore`).

import { create } from "zustand";
import type { OwnScreen, UnreadScreenNote } from "@/lib/unread-screen";

interface UnreadScreenState {
  bySession: Record<string, UnreadScreenNote>;
  /** A Claude Code screen the launcher sent (a `cmd.tui` slash command, a full-screen view), per
   *  session: while it is up the screen is not an unread one. Not drawn, so no re-render. */
  own: Map<string, OwnScreen>;
  /** The composer sent a command that opens one of Claude Code's own screens. */
  armOwnScreen: (sessionId: string, now?: number) => void;
  /** `null` clears the session's note (the screen was read, or the prompt went). */
  setNote: (sessionId: string, note: UnreadScreenNote | null) => void;
  clearSession: (sessionId: string) => void;
}

export const useUnreadScreenStore = create<UnreadScreenState>((set, get) => ({
  bySession: {},
  own: new Map(),
  armOwnScreen: (sessionId, now = Date.now()) => {
    get().own.set(sessionId, { phase: "sent", at: now });
  },
  setNote: (sessionId, note) =>
    set((s) => {
      const prev = s.bySession[sessionId];
      if (!note) {
        if (!prev) return s;
        const next = { ...s.bySession };
        delete next[sessionId];
        return { bySession: next };
      }
      if (prev && prev.installed === note.installed && prev.tested === note.tested) return s;
      return { bySession: { ...s.bySession, [sessionId]: note } };
    }),
  clearSession: (sessionId) =>
    set((s) => {
      s.own.delete(sessionId);
      if (!(sessionId in s.bySession)) return s;
      const next = { ...s.bySession };
      delete next[sessionId];
      return { bySession: next };
    }),
}));
