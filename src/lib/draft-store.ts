// s825-fix2 C7 — the composer's unsent text, per pane: kept across a remount, and put aside on
// demand.
//
// Two measured losses (s825 parity sweep row 9, and F7's follow-up):
//  - Ctrl+S did nothing at all: `defaultPrevented: false`, the field unchanged, and the string
//    "stash" appeared nowhere in `src/**`. Claude Code's own Ctrl+S puts the draft aside and gives
//    it back; here the keystroke fell through to the browser.
//  - a session closed with unsent text asked nothing and the text was gone — reopening showed an
//    empty field (`value: ""`).
//
// localStorage, keyed by tab id, because that is what survives the pane unmounting and remounting
// (solo toggle, detach, layout change) without adding a store the close guard would also have to
// reach into. Every access is wrapped: a quota or scope failure must cost persistence, never a
// keystroke.

import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { useQueueStore, type QueueItem } from "@/stores/queueStore";
import { conversationOf } from "@/lib/ai-title";
import { readLocalJson, removeLocal, writeLocalJson } from "@/lib/local-store";
import { draftOf } from "@/lib/draft-of";
import { moveParked, park, readWaitingRoom, ROOM_PREFIX, waitingRoomKey } from "@/lib/waiting-room";

const DRAFT_PREFIX = "lc-draft:";
const STASH_PREFIX = "lc-stash:";
const QUEUE_PREFIX = "lc-queue:";

/** The unsent text of this pane's composer. `""` when there is none. */
export function readDraft(tabId: string): string {
  try {
    return window.localStorage.getItem(DRAFT_PREFIX + tabId) ?? "";
  } catch {
    return "";
  }
}

/** Save (or, for empty text, drop) this pane's unsent text. */
export function writeDraft(tabId: string, text: string): void {
  try {
    if (text) window.localStorage.setItem(DRAFT_PREFIX + tabId, text);
    else window.localStorage.removeItem(DRAFT_PREFIX + tabId);
  } catch {
    // best-effort
  }
}

function readStash(tabId: string): string[] {
  try {
    const raw = window.localStorage.getItem(STASH_PREFIX + tabId);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

function writeStash(tabId: string, items: string[]): void {
  try {
    if (items.length) window.localStorage.setItem(STASH_PREFIX + tabId, JSON.stringify(items));
    else window.localStorage.removeItem(STASH_PREFIX + tabId);
  } catch {
    // best-effort
  }
}

/** Put a draft aside. Empty text is not a stash. Returns the new stash depth. */
export function pushStash(tabId: string, text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return stashCount(tabId);
  const items = readStash(tabId);
  items.push(text);
  writeStash(tabId, items);
  return items.length;
}

/** Take the most recently stashed draft back. `null` when the stash is empty. */
export function popStash(tabId: string): string | null {
  const items = readStash(tabId);
  const last = items.pop();
  if (last === undefined) return null;
  writeStash(tabId, items);
  return last;
}

/** How many drafts this pane has put aside. */
export function stashCount(tabId: string): number {
  return readStash(tabId).length;
}

// B870 (3) (a tester 16.12: a session closed with unsent text opened again empty): the text is kept
// under the SESSION's id when its pane closes, and given back once, by the next pane that opens it.

interface ClosedDraft {
  draft: string;
  stash: string[];
  at: number;
  /** B902: the files in the box */
  attachments?: ComposerCarry["attachments"];
  /** B902: the conversation the pane went on to (/clear, /branch), when it is not the pane's session */
  also?: string;
  /** B902: the messages of its queue, parked under the pane's session */
  parked?: string[];
}
const CLOSED_KEY = "lc-closed-drafts";
/** How many closed sessions keep their text; the oldest goes first. */
const CLOSED_MAX = 30;

const readClosed = () => readLocalJson<Record<string, ClosedDraft>>(CLOSED_KEY, {});

/** A pane closes: its unsent text and stash go under its session's id. */
function keepClosedDraft(tabId: string, sessionId: string, parked: string[]): void {
  const { [sessionId]: _old, ...others } = readClosed();
  const draft = readDraft(tabId);
  const stash = readStash(tabId);
  const { attachments } = captureComposer(tabId);
  const also = conversationOf(sessionId);
  const kept: ClosedDraft = { draft, stash, at: Date.now(), ...(attachments.length ? { attachments } : {}), ...(also !== sessionId ? { also, ...(parked.length ? { parked } : {}) } : {}) };
  const mine = draft.trim() || stash.length || attachments.length || kept.parked ? { [sessionId]: kept } : {};
  if (!_old && Object.keys(mine).length === 0) return;
  const newest = Object.entries({ ...others, ...mine }).sort(([, a], [, b]) => b.at - a.at);
  writeLocalJson(CLOSED_KEY, Object.fromEntries(newest.slice(0, CLOSED_MAX)));
}

/** What the session's last pane left unsent, taken out of the store. */
export function takeClosedDraft(sessionId: string | null | undefined): ComposerCarry | undefined {
  if (!sessionId) return undefined;
  const all = readClosed();
  const under = all[sessionId] ? sessionId : Object.keys(all).find((id) => all[id]!.also === sessionId);
  if (!under) return undefined;
  const { [under]: kept, ...others } = all;
  writeLocalJson(CLOSED_KEY, others);
  if (under !== sessionId && kept!.parked) moveParked(under, sessionId, kept!.parked);
  return { draft: kept!.draft, stash: kept!.stash, attachments: kept!.attachments ?? [] };
}

/** B902: a pane closes: the text, the stash and the files in its box stay with its session, and the
 *  messages it still held are parked there: they go when the user sends them, never by themselves. Before
 *  the pane's stores are cleared. */
export function keepForSession(tabId: string, sessionId: string | null | undefined): void {
  if (!sessionId) return;
  const now = Date.now();
  const room = waitingRoomKey(sessionId, tabId);
  const before = new Set(readWaitingRoom(room).map((m) => m.id));
  useQueueStore.getState().get(tabId).forEach((q, i) => {
    const { text, attachmentPaths } = draftOf([q]);
    const files = attachmentPaths.map((path) => ({ path, name: path.split(/[\\/]/).pop() ?? path }));
    park(room, text, files, now + i);
  });
  keepClosedDraft(tabId, sessionId, readWaitingRoom(room).map((m) => m.id).filter((id) => !before.has(id)));
}

/** Drop everything this pane kept (called when its tab is closed for good). */
export function clearDrafts(tabId: string): void {
  try {
    window.localStorage.removeItem(DRAFT_PREFIX + tabId);
    window.localStorage.removeItem(STASH_PREFIX + tabId);
  } catch {
    // best-effort
  }
  removeLocal(QUEUE_PREFIX + tabId);
}

// B810 (the maintainer 3.12: a long message waiting in a pane's queue was gone when the app was
// closed - the queue lived only in memory): each pane's queue is written beside its draft on every
// change, and a restore carries it to the new pane like the draft, where it waits for the session.

/** What a queued message keeps on disk (its bubble id and edit state belong to this run). */
export type SavedQueueItem = Pick<QueueItem, "text" | "sessionId" | "queuedAt" | "attachmentPaths">;

/** B862: a live pane's message keeps how it waited: one held for after the turn went into the running
 *  turn once its pane was reopened. */
type CarriedQueueItem = SavedQueueItem & Pick<QueueItem, "waitsForStart" | "afterAttach">;

function readQueue(tabId: string): SavedQueueItem[] {
  const parsed = readLocalJson<unknown>(QUEUE_PREFIX + tabId, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((q): q is SavedQueueItem => !!q && typeof q.text === "string" && q.text.trim() !== "");
}

/** A full storage costs the copy on disk, never the queue in memory. */
function writeQueue(tabId: string, items: readonly QueueItem[]): void {
  if (items.length === 0) removeLocal(QUEUE_PREFIX + tabId);
  else writeLocalJson(QUEUE_PREFIX + tabId, items.map(savedItem));
}

const savedItem = ({ text, sessionId, queuedAt, attachmentPaths }: QueueItem): SavedQueueItem => ({ text, sessionId, queuedAt, ...(attachmentPaths?.length ? { attachmentPaths } : {}) });

/** Keeps every pane's queue on disk while it changes; returns the stop. Called once per window. */
export function persistQueues(): () => void {
  return useQueueStore.subscribe((s, prev) => {
    if (s.byTab === prev.byTab) return;
    for (const tabId of new Set([...Object.keys(s.byTab), ...Object.keys(prev.byTab)])) {
      if (s.byTab[tabId] !== prev.byTab[tabId]) writeQueue(tabId, s.byTab[tabId] ?? []);
    }
  });
}

// B2 — a restart that replaces the tab (model / effort change on a fresh session, T1877; the model
// picker's restart fallback) gives the new pane a NEW tab id, and everything above is keyed by tab
// id: the new composer opened empty and the old tab's draft was cleared with it. The restart now
// takes the composer's contents off the old tab and hands them to `openTab`, which puts them under
// the new id BEFORE the new pane mounts (the composer reads its draft once, at mount).

/** B902: the box once `sent` went out: empty, or what was typed since. */
export function leftInBox(now: string, sent: string): string {
  if (now === sent) return "";
  return now.startsWith(sent) && /^\s/.test(now.slice(sent.length)) ? now.slice(sent.length).trimStart() : now;
}

/** Everything the composer holds that a tab-replacing restart must carry over. */
export interface ComposerCarry {
  draft: string;
  stash: string[];
  attachments: { path: string; name: string; label?: string }[];
  /** B610 part 2: a message sent while another window held the session - it waits in the new pane's
   *  tray and goes by itself once the pane holds the session (the same drain as a start-up send). */
  queued?: { text: string; sessionId: string | null; attachmentPaths?: string[]; /** B837: it was the head of the queue: before the rest of it */ first?: boolean; /** B902: the box's words it was made of, still in the draft */ box?: string };
  /** The pane's queue, oldest first: the previous run's (B810), or a live pane's with how each
   *  message waits (B862). */
  queue?: CarriedQueueItem[];
  /** B822: the previous run's tab id the carry was read from; its keys are cleared only once the
   *  carry is stored under the new pane's id, so a restore that cannot place the pane loses nothing. */
  fromTabId?: string;
}

/** Read this pane's unsent text, stash, queued attachments and (B837) held messages (nothing is removed). */
export function captureComposer(tabId: string): ComposerCarry {
  const queue = useQueueStore.getState().get(tabId).map((q): CarriedQueueItem => ({ ...savedItem(q), waitsForStart: q.waitsForStart, afterAttach: q.afterAttach }));
  return {
    ...(queue.length ? { queue } : {}),
    draft: readDraft(tabId),
    stash: readStash(tabId),
    attachments: useAttachmentsStore
      .getState()
      .forTab(tabId)
      .map((a) => ({ path: a.path, name: a.name, label: a.label })),
  };
}

// B724 (report 2026-11-30-1841): tab ids used to restart at `tab-1` on every start of Mizar, so a
// new pane took the id - and the draft - of a pane of the previous run. Ids now carry the run (see
// tabsStore's newTabId); what an earlier run left is either carried by a restore or dropped at start.

/** Drop every draft and stash whose tab is not in `keep` (the tab ids the recovery snapshot will
 *  restore). Called once at start, before any pane of this run exists. */
export function pruneStaleDrafts(keep: Set<string>): void {
  try {
    const store = window.localStorage;
    const stale: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key) continue;
      const prefix = [DRAFT_PREFIX, STASH_PREFIX, QUEUE_PREFIX].find((pre) => key.startsWith(pre));
      const id = prefix ? key.slice(prefix.length) : null;
      if (id !== null && !keep.has(id)) stale.push(key);
    }
    stale.forEach((k) => store.removeItem(k));
  } catch {
    // best-effort
  }
}

/** A restored pane's composer from the previous run, read off its old tab id (nothing when the
 *  pane had no draft or stash). The restore hands it to `openTab`, which puts it under the new id;
 *  B822: the old keys stay until then (`restoreComposer` clears them), so an `openTab` that throws
 *  (the tab limit) leaves the queue and draft on disk. */
export function carryFromPreviousRun(oldTabId: string | undefined): ComposerCarry | undefined {
  if (!oldTabId) return undefined;
  const draft = readDraft(oldTabId);
  const stash = readStash(oldTabId);
  const queue = readQueue(oldTabId);
  if (!draft && !stash.length && !queue.length) return undefined;
  return { draft, stash, attachments: [], ...(queue.length ? { queue } : {}), fromTabId: oldTabId };
}

/** Put a captured composer under a (new) pane's tab id; a carry from the previous run leaves its
 *  old tab id then (B822). */
export function restoreComposer(tabId: string, carry: ComposerCarry | undefined): void {
  if (!carry) return;
  if (carry.draft) writeDraft(tabId, carry.draft);
  if (carry.stash.length) writeStash(tabId, carry.stash);
  if (carry.attachments.length) useAttachmentsStore.getState().restore(tabId, carry.attachments);
  // B811: the send the reopen carried and the previous run's queue (B810) go into a pane that attaches
  // to a running session: once it holds it. B862: a live pane's held messages wait as they did.
  const toAttach = { waitsForStart: true, afterAttach: true };
  const q = carry.queued ? [{ ...carry.queued, ...toAttach }] : [];
  const held = (carry.queue ?? []).map((i) => (carry.fromTabId ? { ...i, ...toAttach } : i));
  for (const i of carry.queued?.first ? [...q, ...held] : [...held, ...q]) {
    useQueueStore.getState().push(tabId, i.text, i.sessionId, undefined, i.attachmentPaths, i.waitsForStart, i.afterAttach);
  }
  if (carry.fromTabId && carry.fromTabId !== tabId) clearDrafts(carry.fromTabId);
}

/** B903: the files a parked, queued or unsent message still names, from every pane's and session's store: what
 *  Mizar clears at its start leaves them. */
export function filesInUse(): string[] {
  const found = new Set<string>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      const { path, attachmentPaths, ...rest } = v as Record<string, unknown>;
      if (typeof path === "string") found.add(path);
      if (Array.isArray(attachmentPaths)) attachmentPaths.forEach((p) => typeof p === "string" && found.add(p));
      Object.values(rest).forEach(walk);
    }
  };
  try {
    const store = window.localStorage;
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i) ?? "";
      if (key === CLOSED_KEY || key.startsWith(QUEUE_PREFIX) || key.startsWith(ROOM_PREFIX)) walk(readLocalJson<unknown>(key, null));
    }
  } catch {
    // best-effort
  }
  return [...found];
}
