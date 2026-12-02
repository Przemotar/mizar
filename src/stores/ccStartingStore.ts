import { create } from "zustand";
import { listenEvent } from "@/lib/tauri";

/**
 * T1865 - sessions whose send the backend is HOLDING because Claude Code has not drawn its prompt
 * yet (`write_session`, at most 30 s, B784). The backend announces the hold on `cc-starting:<id>`
 * (`{ held: true }` / `{ held: false }`); the composer reads it to say "Claude Code is starting...".
 */
interface CcStartingState {
  held: Record<string, boolean>;
  set: (sessionId: string, held: boolean) => void;
}

export const useCcStartingStore = create<CcStartingState>((set) => ({
  held: {},
  set: (sessionId, held) =>
    set((s) => {
      if (Boolean(s.held[sessionId]) === held) return s;
      const next = { ...s.held };
      if (held) next[sessionId] = true;
      else delete next[sessionId];
      return { held: next };
    }),
}));

/** Subscribe the store to one session's hold announcements. Returns the unsubscribe. */
export function listenCcStarting(sessionId: string): () => void {
  const un = listenEvent<{ held?: boolean }>(
    `cc-starting:${sessionId}`,
    (payload) => {
      useCcStartingStore.getState().set(sessionId, payload?.held === true);
    },
    () => {
      // Outside Tauri (tests, the browser preview) there is no backend to hold anything.
    },
  );
  return () => {
    un();
    useCcStartingStore.getState().set(sessionId, false);
  };
}
