// B94 stage 1: the last OSC 7501 state Claude Code sent, per PTY session. Read-only for now: the
// report's Pane state and the diagnostics list show it; nothing a pane draws is derived from it.
//
// Its own store (not a field of `ccStatusStore`): that store's entry is rebuilt from the screen ten
// times a second, which would wipe a field it does not own. Same per-session guard as the others:
// `PtyLiveStatus` clears the entry when its session's buffer goes away.

import { create } from "zustand";
import type { ProgramStatus, ProgramStatusRecord } from "@/lib/osc7501";
import { writeInfoToAppLog } from "@/lib/crash-log";

interface ProgramStatusState {
  bySession: Record<string, ProgramStatusRecord>;
  /** A state from the live stream, or (`replayed`) from the backlog a mounting buffer replays:
   *  a replayed one never overwrites a live one. */
  note: (sessionId: string, status: ProgramStatus, at: number, replayed: boolean) => void;
  clearSession: (sessionId: string) => void;
}

export const useProgramStatusStore = create<ProgramStatusState>((set, get) => ({
  bySession: {},
  note: (sessionId, status, at, replayed) => {
    const prev = get().bySession[sessionId];
    if (replayed && prev && !prev.replayed) return;
    // B620: the first live state a session sends says the channel works on this platform and host
    if (!replayed && !prev) writeInfoToAppLog(`[osc7501] first live state ${status.state} (session ${sessionId.slice(0, 8)})`);
    set((s) => ({ bySession: { ...s.bySession, [sessionId]: { status, at, replayed } } }));
  },
  clearSession: (sessionId) =>
    set((s) => {
      if (!(sessionId in s.bySession)) return s;
      const next = { ...s.bySession };
      delete next[sessionId];
      return { bySession: next };
    }),
}));
