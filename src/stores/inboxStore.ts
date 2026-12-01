// B628 (his pick 2026-11-24, variant 2): the Inbox's marks (settled, a failed row he has opened), its folds, and the one Undo every row action offers for 5 s. The marks live for the app's
// run: a pane's id is new after a restart (a recorded default, O0071).

import { create } from "zustand";
import { NO_MARKS, type InboxMarks } from "@/lib/sidebar-inbox";
import { markUnread, noteSeen, restoreSeen, seenAt } from "@/stores/paneSignalStore";

/** How long a row action's Undo stays. */
export const UNDO_MS = 5000;

export type InboxFold = "working" | "settled";

export interface InboxUndo {
  id: number;
  /** "Settled", "Marked unread", ... - the toast's words. */
  verb: string;
  /** The row's name, after the verb. */
  name: string;
  revert: () => void;
}

interface InboxState extends InboxMarks {
  open: Record<InboxFold, boolean>;
  undo: InboxUndo | null;
  toggleFold: (f: InboxFold) => void;
  settle: (tabId: string, name: string) => void;
  unsettle: (tabId: string, name: string) => void;
  markRowUnread: (tabId: string, name: string) => void;
  /** He opened a failed row: "failed" clears. */
  noteErrorSeen: (tabId: string) => void;
  runUndo: () => void;
  dropUndo: (id: number) => void;
}

let undoId = 1;

function without<T>(m: Record<string, T>, k: string): Record<string, T> {
  if (!(k in m)) return m;
  const next = { ...m };
  delete next[k];
  return next;
}

export const useInboxStore = create<InboxState>((set, get) => {
  /** Remember the row's marks and seen time, so the action's Undo puts them back. */
  const offer = (verb: string, name: string, tabId: string) => {
    const before = { settled: get().settled[tabId], seen: seenAt(tabId) };
    set({
      undo: {
        id: undoId++,
        verb,
        name,
        revert: () => {
          set((s) => ({
            settled: before.settled === undefined ? without(s.settled, tabId) : { ...s.settled, [tabId]: before.settled },
          }));
          if (seenAt(tabId) !== before.seen) restoreSeen(tabId, before.seen);
        },
      },
    });
  };
  return {
    ...NO_MARKS,
    // his pick 27.11 (2): Working expanded by default, one click folds it
    open: { working: true, settled: false },
    undo: null,
    toggleFold: (f) => set((s) => ({ open: { ...s.open, [f]: !s.open[f] } })),
    settle: (tabId, name) => {
      offer("Settled", name, tabId);
      // settled = seen: a finished turn he settles is not "your turn" any more
      noteSeen(tabId);
      set((s) => ({ settled: { ...s.settled, [tabId]: Date.now() } }));
    },
    unsettle: (tabId, name) => {
      offer("Unsettled", name, tabId);
      set((s) => ({ settled: without(s.settled, tabId) }));
    },
    markRowUnread: (tabId, name) => {
      offer("Marked unread", name, tabId);
      markUnread(tabId);
    },
    noteErrorSeen: (tabId) => set((s) => (s.errorSeen[tabId] ? s : { errorSeen: { ...s.errorSeen, [tabId]: true } })),
    runUndo: () => {
      const u = get().undo;
      if (!u) return;
      set({ undo: null });
      u.revert();
    },
    dropUndo: (id) => set((s) => (s.undo?.id === id ? { undo: null } : s)),
  };
});
