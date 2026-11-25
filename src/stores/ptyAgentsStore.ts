// s827 (C9) — what Claude Code's TUI says is running, per session.
//
// The parent transcript stopped being enough: on CC 2.1.263 a `Task` dispatch answers "Async agent
// launched successfully" and nothing else, so the transcript-derived subagent strip stayed empty
// while two agents were plainly working (measured live). The TUI draws them under its footer;
// `PtyLiveStatus` already holds that buffer, parses it with `parseAgentsStrip`, and publishes here.
//
// A store, not a 28th `window` CustomEvent — the s825 audit named the DOM event bus as this app's
// coupling pain, and `ccStatusStore` set the direction for exactly this shape of data.
//
// Same per-session-cache guard as `ccStatusStore`: entries are keyed by session id and must be
// cleared when a session closes, or the map grows for the process lifetime.

import { create } from "zustand";
import type { PtyAgentsStrip } from "@/lib/pty-agents";

interface PtyAgentsState {
  bySession: Record<string, PtyAgentsStrip>;
  /** Publish the newest parse; `null` clears the session's strip (no agents on screen). */
  setStrip: (sessionId: string, strip: PtyAgentsStrip | null) => void;
  clearSession: (sessionId: string) => void;
  clearAll: () => void;
}

export const usePtyAgentsStore = create<PtyAgentsState>((set) => ({
  bySession: {},
  setStrip: (sessionId, strip) =>
    set((s) => {
      if (!strip) {
        if (!(sessionId in s.bySession)) return s;
        const next = { ...s.bySession };
        delete next[sessionId];
        return { bySession: next };
      }
      return { bySession: { ...s.bySession, [sessionId]: strip } };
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
