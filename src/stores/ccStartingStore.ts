import { create } from "zustand";

/**
 * T1865 - sessions whose send the backend is HOLDING because Claude Code has not drawn its prompt
 * yet (`write_session`, at most 15 s). The backend announces the hold on `cc-starting:<id>`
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
  let un: (() => void) | null = null;
  let cancelled = false;
  void import("@tauri-apps/api/event")
    .then(({ listen }) =>
      listen<{ held?: boolean }>(`cc-starting:${sessionId}`, (evt) => {
        useCcStartingStore.getState().set(sessionId, evt.payload?.held === true);
      }),
    )
    .then((u) => {
      if (cancelled) u();
      else un = u;
    })
    .catch(() => {
      // Outside Tauri (tests, the browser preview) there is no backend to hold anything.
    });
  return () => {
    cancelled = true;
    un?.();
    useCcStartingStore.getState().set(sessionId, false);
  };
}
