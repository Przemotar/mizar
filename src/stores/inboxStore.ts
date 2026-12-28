// B628 (his pick 2026-11-24, variant 2): the Inbox's marks (settled, a failed row he has opened), its folds, and the one Undo every row action offers for 5 s. The marks live for the app's
// run: a pane's id is new after a restart (a recorded default, O0071).

import { create } from "zustand";
import { readLocalJson, writeLocalJson } from "@/lib/local-store";
import { NO_MARKS, type InboxMarks } from "@/lib/sidebar-inbox";
import { markUnread, noteSeen, restoreSeen, seenAt } from "@/stores/paneSignalStore";

/** How long a row action's Undo stays. */
export const UNDO_MS = 5000;

export type InboxFold = "old" | "settled" | "muted" | "projects";

/** The projects stay as the user left them; the other folds start closed. */
const PROJECTS_KEY = "lc.projectsOpen";

export interface InboxUndo {
  id: number;
  /** "Settled", "Marked unread", ... - the toast's words. */
  verb: string;
  /** The row's name, after the verb. */
  name: string;
  revert: () => void;
}

/** B928: sessions closed from the list. Each close has its own Undo; the end runs by the store's clock,
 *  whether or not the list is drawn. */
export interface InboxClose extends InboxUndo {
  uuids: readonly string[];
  commit: () => void;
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
  /** An action whose Undo is its own (B934: muting a project). */
  offerUndo: (verb: string, name: string, revert: () => void) => void;
  runUndo: () => void;
  dropUndo: (id: number) => void;
  /** B928: the sessions out of the list while their close's Undo stands and their end runs. */
  closing: Record<string, true>;
  setClosing: (uuids: readonly string[], on: boolean) => void;
  closes: InboxClose[];
  offerClose: (name: string, uuids: readonly string[], revert: () => void, commit: () => void) => void;
  undoClose: (id: number) => void;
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
    open: { old: false, settled: false, muted: false, projects: readLocalJson(PROJECTS_KEY, false) },
    undo: null,
    toggleFold: (f) => {
      const open = { ...get().open, [f]: !get().open[f] };
      if (f === "projects") writeLocalJson(PROJECTS_KEY, open.projects);
      set({ open });
    },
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
    offerUndo: (verb, name, revert) => set({ undo: { id: undoId++, verb, name, revert } }),
    runUndo: () => {
      const u = get().undo;
      const close = get().closes.at(-1);
      if (close && close.id > (u?.id ?? 0)) return get().undoClose(close.id);
      if (!u) return;
      set({ undo: null });
      u.revert();
    },
    dropUndo: (id) => set((s) => (s.undo?.id === id ? { undo: null } : s)),
    closing: {},
    setClosing: (uuids, on) =>
      set((s) => {
        const closing = { ...s.closing };
        for (const u of uuids) if (on) closing[u] = true; else delete closing[u];
        return { closing };
      }),
    closes: [],
    offerClose: (name, uuids, revert, commit) => {
      const id = undoId++;
      get().setClosing(uuids, true);
      set((s) => ({ closes: [...s.closes, { id, verb: "Closed", name, uuids, revert, commit }] }));
      setTimeout(() => {
        if (!get().closes.some((x) => x.id === id)) return;
        set((s) => ({ closes: s.closes.filter((x) => x.id !== id) }));
        commit();
      }, UNDO_MS);
    },
    undoClose: (id) => {
      const close = get().closes.find((x) => x.id === id);
      if (!close) return;
      set((s) => ({ closes: s.closes.filter((x) => x.id !== id) }));
      get().setClosing(close.uuids, false);
      close.revert();
    },
  };
});
