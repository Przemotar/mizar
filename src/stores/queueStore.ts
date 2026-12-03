import { create } from "zustand";

// Per-tab command queue. Lets the user compose multiple prompts while
// Claude Code is mid-response, then ship them sequentially. B810: no longer
// volatile - draft-store's persistQueues keeps each pane's queue on disk and a
// restore carries it to the new pane (a closed app lost a long queued message).
//
// Keyed by `tabId`. When a tab closes, App.tsx calls `clearTab(tabId)`
// so stale entries don't accumulate.

export interface QueueItem {
  id: string;
  text: string;
  queuedAt: string; // ISO time for sort / tooltip
  /**
   * T1419 #20 (s701): the session this text was COMPOSED AGAINST — a queued prompt belongs to the
   * conversation the user was looking at, not to "whatever session this tab holds when the timer
   * fires". `null` = composed before the tab had any session (the legitimate "type while it spawns"
   * case), so it may land in the tab's FIRST session.
   *
   * The ghost "C": a truncated greeting typed into a live session, which then restarted -- the queue
   * is keyed by tabId, survived the swap, and auto-fired into the fresh TUI as its first message.
   */
  sessionId: string | null;
  /**
   * s836 point O: the id of the optimistic USER BUBBLE this text already drew.
   *
   * The owner's screen showed the same message three times: the composer drew a bubble, the
   * backend refused the submit ("BOOTING"), the text went to the queue, and every later delivery
   * attempt drew ANOTHER bubble. A message is one message; carrying its bubble id means the drain
   * can re-send the text without re-announcing it.
   */
  echoId?: string;
  /**
   * s837 point 25: the files this text carries. The paths travel in the payload (transport), but
   * the bubble must not print them — and the bubble for a queued message is drawn at DELIVERY, long
   * after the composer that knew about the attachments is gone. Without them the operator's screen
   * showed a raw `/var/folders/.../clipboard-….png` under his own sentence.
   */
  attachmentPaths?: string[];
  /** B250 M2: typed while Claude Code was still on a start-up question (folder trust, a new MCP
   *  server): it goes by itself once the session is ready, never into the question. */
  waitsForStart?: boolean;
  /** B811: carried into a NEW pane that attaches to a session already running (a take-back from
   *  another window, a restore): once the pane holds the session it goes even mid-turn, as Claude
   *  Code queues it. A start-up wait without this flag still waits for ready. */
  afterAttach?: boolean;
}

interface QueueState {
  byTab: Record<string, QueueItem[]>;
  push: (
    tabId: string,
    text: string,
    sessionId?: string | null,
    echoId?: string,
    attachmentPaths?: string[],
    waitsForStart?: boolean,
    afterAttach?: boolean,
  ) => void;
  remove: (tabId: string, id: string) => void;
  /** Shift the head item; returns it or null if queue was empty. */
  shift: (tabId: string) => QueueItem | null;
  /** s813 (audit P0#1): put an already-shifted item BACK at the head — the drain path's write can
   *  fail AFTER the shift (boot refusal, dead PTY), and a shifted-then-dropped item is the user's
   *  words lost. Mirrors PaneInput's re-queue rule at the send side. */
  unshift: (tabId: string, item: QueueItem) => void;
  /**
   * T1419 #20: remove every item composed against a DIFFERENT session than `sessionId`, and return
   * them so the caller can surface the text (never drop a user's words silently). Items tagged
   * `null` survive — they were composed for the session that is only now arriving.
   *
   * This is the guard, and it sits at the SEND side on purpose: "clear the queue on spawn" would
   * have to be repeated in every restart path (palette · pane · model-picker · resume · adopt) and
   * the next path added would reopen the bug — the exact shape of the `-p` billing leak.
   */
  dropForeign: (tabId: string, sessionId: string) => QueueItem[];
  clearTab: (tabId: string) => void;
  get: (tabId: string) => QueueItem[];
  /**
   * s836 point T - take an item OUT for editing, remembering where it stood.
   *
   * A queued message is not sent yet, so it is still his to change. Editing happens in the
   * composer (the only text field in the pane), which means the item leaves the queue while it is
   * being edited - and `insertAt` puts it back exactly where it was, so a queue of three does not
   * reorder itself because he fixed a typo in the second one.
   */
  takeForEdit: (tabId: string, id: string) => { item: QueueItem; index: number } | null;
  insertAt: (tabId: string, index: number, item: QueueItem) => void;
}

let seq = 0;

export const useQueueStore = create<QueueState>((set, get) => ({
  byTab: {},
  push: (tabId, text, sessionId = null, echoId, attachmentPaths, waitsForStart, afterAttach) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const item: QueueItem = {
      id: `q-${++seq}`,
      text: trimmed,
      queuedAt: new Date().toISOString(),
      sessionId,
      echoId,
      attachmentPaths,
      ...(waitsForStart ? { waitsForStart } : {}),
      ...(waitsForStart && afterAttach ? { afterAttach } : {}),
    };
    set((state) => ({
      byTab: {
        ...state.byTab,
        [tabId]: [...(state.byTab[tabId] ?? []), item],
      },
    }));
  },
  remove: (tabId, id) => {
    set((state) => ({
      byTab: {
        ...state.byTab,
        [tabId]: (state.byTab[tabId] ?? []).filter((q) => q.id !== id),
      },
    }));
  },
  shift: (tabId) => {
    const current = get().byTab[tabId] ?? [];
    if (current.length === 0) return null;
    const [head, ...rest] = current;
    set((state) => ({
      byTab: { ...state.byTab, [tabId]: rest },
    }));
    return head;
  },
  unshift: (tabId, item) => {
    set((state) => ({
      byTab: {
        ...state.byTab,
        [tabId]: [item, ...(state.byTab[tabId] ?? [])],
      },
    }));
  },
  dropForeign: (tabId, sessionId) => {
    const current = get().byTab[tabId] ?? [];
    const foreign = current.filter((q) => q.sessionId !== null && q.sessionId !== sessionId);
    if (foreign.length === 0) return [];
    const kept = current.filter((q) => q.sessionId === null || q.sessionId === sessionId);
    set((state) => ({ byTab: { ...state.byTab, [tabId]: kept } }));
    return foreign;
  },
  takeForEdit: (tabId, id) => {
    const list = get().byTab[tabId] ?? [];
    const index = list.findIndex((i) => i.id === id);
    if (index < 0) return null;
    const item = list[index]!;
    set((state) => ({
      byTab: {
        ...state.byTab,
        [tabId]: (state.byTab[tabId] ?? []).filter((i) => i.id !== id),
      },
    }));
    return { item, index };
  },
  insertAt: (tabId, index, item) =>
    set((state) => {
      const list = [...(state.byTab[tabId] ?? [])];
      const at = Math.max(0, Math.min(index, list.length));
      list.splice(at, 0, item);
      return { byTab: { ...state.byTab, [tabId]: list } };
    }),
  clearTab: (tabId) => {
    set((state) => {
      if (!(tabId in state.byTab)) return state;
      const next = { ...state.byTab };
      delete next[tabId];
      return { byTab: next };
    });
  },
  get: (tabId) => get().byTab[tabId] ?? [],
}));
