// B430 stage 3: the review's state per SESSION - the line comments (drafts and sent ones), the one
// open editor and the files marked viewed - kept across a remount of the Changes view and a restart
// of the app (localStorage, one key per session; every access in try/catch, a failed read is an
// empty review). Plus, per pane, the last Send (what went into the composer, for Undo).

import { create } from "zustand";
import type { CommentSide, ReviewComment } from "@/lib/review-comments";

/** The comment being written (a new one, or `id` = the saved one being edited). */
export interface ReviewEditor {
  id?: string;
  path: string;
  side: CommentSide;
  start: number;
  end: number;
  text: string;
  scope: string;
  /** The lines' text and sort position, taken from the drawn hunks when the editor opened. */
  lines: string[];
  sortLine: number;
}

export interface SessionReview {
  comments: ReviewComment[];
  editor: ReviewEditor | null;
  viewed: Record<string, true>;
}

/** The last Send in a pane: the text put into the composer and the comments it marked sent. */
export interface LastSend {
  sessionId: string;
  content: string;
  ids: string[];
  at: number;
  /** Undo found the review edited in the box and left it (the line says so, without Undo). */
  undoFailed?: boolean;
}

export const REVIEW_KEY_PREFIX = "claude-launcher:review:";
/** A stored review not written for this long is dropped when the store starts. */
export const REVIEW_KEEP_MS = 14 * 24 * 3600 * 1000;

const EMPTY: SessionReview = { comments: [], editor: null, viewed: {} };

function load(sessionId: string): SessionReview {
  try {
    const raw = window.localStorage.getItem(REVIEW_KEY_PREFIX + sessionId);
    if (!raw) return EMPTY;
    const v = JSON.parse(raw) as Partial<SessionReview>;
    return {
      comments: Array.isArray(v.comments) ? v.comments.filter((c) => c && typeof c.id === "string" && typeof c.path === "string") : [],
      editor: v.editor && typeof v.editor.path === "string" ? v.editor : null,
      viewed: v.viewed && typeof v.viewed === "object" ? v.viewed : {},
    };
  } catch {
    return EMPTY;
  }
}

function save(sessionId: string, r: SessionReview): void {
  try {
    if (!r.comments.length && !r.editor && !Object.keys(r.viewed).length) window.localStorage.removeItem(REVIEW_KEY_PREFIX + sessionId);
    else window.localStorage.setItem(REVIEW_KEY_PREFIX + sessionId, JSON.stringify({ ...r, updatedAt: Date.now() }));
  } catch {
    // best-effort: the review still lives in memory for this run
  }
}

/** Drops stored reviews not written for REVIEW_KEEP_MS (an unreadable one too). Every access guarded. */
export function pruneStoredReviews(now = Date.now()): number {
  let dropped = 0;
  try {
    const ls = window.localStorage;
    const keys: string[] = [];
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (k && k.startsWith(REVIEW_KEY_PREFIX)) keys.push(k);
    }
    for (const k of keys) {
      try {
        const v = JSON.parse(ls.getItem(k) ?? "null") as { updatedAt?: unknown } | null;
        const at = typeof v?.updatedAt === "number" ? v.updatedAt : 0;
        if (now - at > REVIEW_KEEP_MS) {
          ls.removeItem(k);
          dropped++;
        }
      } catch {
        try {
          ls.removeItem(k);
          dropped++;
        } catch {
          // storage refused: leave it
        }
      }
    }
  } catch {
    // no storage
  }
  return dropped;
}

/** The stored review of a session not touched in this run yet, read once (no state write in a render). */
const peeked = new Map<string, SessionReview>();
export function peekReview(sessionId: string): SessionReview {
  let r = peeked.get(sessionId);
  if (!r) {
    r = load(sessionId);
    peeked.set(sessionId, r);
  }
  return r;
}

/** Tests: forget what was read from localStorage. */
export function resetReviewCache(): void {
  peeked.clear();
  useReviewStore.setState({ bySession: {}, lastSend: {} });
}

let seq = 0;
const newId = () => `c${Date.now().toString(36)}${(seq++).toString(36)}`;

interface State {
  bySession: Record<string, SessionReview>;
  lastSend: Record<string, LastSend>;
  openEditor: (sessionId: string, e: ReviewEditor) => void;
  setEditorText: (sessionId: string, text: string) => void;
  closeEditor: (sessionId: string) => void;
  /** Saves the open editor as a comment (a new one, or the edited one); an empty text saves nothing. */
  saveEditor: (sessionId: string) => void;
  remove: (sessionId: string, id: string) => void;
  /** Comments that followed their quoted text to new line numbers (the file was re-read). */
  moveComments: (sessionId: string, moves: ReadonlyArray<{ id: string; start: number; end: number }>) => void;
  clearSent: (sessionId: string) => void;
  toggleViewed: (sessionId: string, path: string) => void;
  markSent: (tabId: string, sessionId: string, ids: string[], content: string, at: number) => void;
  /** Undo: the comments are drafts again and the pane forgets the send. */
  undoSend: (tabId: string) => LastSend | null;
  /** Undo found the review edited in the box: the comments stay sent, the line says so. */
  markUndoFailed: (tabId: string) => void;
  forgetSend: (tabId: string) => void;
}

if (typeof window !== "undefined") pruneStoredReviews();

export const useReviewStore = create<State>((set, get) => {
  const cur = (sid: string) => get().bySession[sid] ?? peekReview(sid);
  const put = (sid: string, f: (r: SessionReview) => SessionReview) => {
    const next = f(cur(sid));
    save(sid, next);
    set((s) => ({ bySession: { ...s.bySession, [sid]: next } }));
  };
  return {
    bySession: {},
    lastSend: {},
    openEditor: (sid, e) => put(sid, (r) => ({ ...r, editor: e })),
    setEditorText: (sid, text) => put(sid, (r) => (r.editor ? { ...r, editor: { ...r.editor, text } } : r)),
    closeEditor: (sid) => put(sid, (r) => ({ ...r, editor: null })),
    saveEditor: (sid) =>
      put(sid, (r) => {
        const e = r.editor;
        if (!e) return r;
        const body = e.text.trim();
        if (!body) return { ...r, editor: null };
        if (e.id) return { ...r, editor: null, comments: r.comments.map((c) => (c.id === e.id ? { ...c, body, sentAt: undefined } : c)) };
        const c: ReviewComment = {
          id: newId(),
          path: e.path,
          side: e.side,
          start: e.start,
          end: e.end,
          lines: e.lines ?? [],
          sortLine: e.sortLine ?? e.start,
          scope: e.scope,
          body,
          createdAt: Date.now(),
        };
        return { ...r, editor: null, comments: [...r.comments, c] };
      }),
    remove: (sid, id) => put(sid, (r) => ({ ...r, comments: r.comments.filter((c) => c.id !== id), editor: r.editor?.id === id ? null : r.editor })),
    moveComments: (sid, moves) => {
      if (!moves.length) return;
      const to = new Map(moves.map((m) => [m.id, m]));
      put(sid, (r) => ({
        ...r,
        comments: r.comments.map((c) => {
          const m = to.get(c.id);
          return m ? { ...c, start: m.start, end: m.end, sortLine: c.sortLine + (m.end - c.end) } : c;
        }),
      }));
    },
    clearSent: (sid) => put(sid, (r) => ({ ...r, comments: r.comments.filter((c) => !c.sentAt) })),
    toggleViewed: (sid, path) =>
      put(sid, (r) => {
        const viewed = { ...r.viewed };
        if (viewed[path]) delete viewed[path];
        else viewed[path] = true;
        return { ...r, viewed };
      }),
    markSent: (tabId, sid, ids, content, at) => {
      const mark = new Set(ids);
      put(sid, (r) => ({ ...r, comments: r.comments.map((c) => (mark.has(c.id) ? { ...c, sentAt: at } : c)) }));
      set((s) => ({ lastSend: { ...s.lastSend, [tabId]: { sessionId: sid, content, ids, at } } }));
    },
    undoSend: (tabId) => {
      const last = get().lastSend[tabId];
      if (!last) return null;
      const ids = new Set(last.ids);
      put(last.sessionId, (r) => ({ ...r, comments: r.comments.map((c) => (ids.has(c.id) ? { ...c, sentAt: undefined } : c)) }));
      get().forgetSend(tabId);
      return last;
    },
    markUndoFailed: (tabId) =>
      set((s) => (s.lastSend[tabId] ? { lastSend: { ...s.lastSend, [tabId]: { ...s.lastSend[tabId]!, undoFailed: true } } } : s)),
    forgetSend: (tabId) =>
      set((s) => {
        if (!s.lastSend[tabId]) return s;
        const lastSend = { ...s.lastSend };
        delete lastSend[tabId];
        return { lastSend };
      }),
  };
});

/** A session's review for a component (a stable empty one before the first read). */
export function useSessionReview(sessionId: string | undefined): SessionReview {
  return useReviewStore((s) => (sessionId ? s.bySession[sessionId] : undefined)) ?? (sessionId ? peekReview(sessionId) : EMPTY);
}
