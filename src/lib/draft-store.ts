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
import { useQueueStore } from "@/stores/queueStore";

const DRAFT_PREFIX = "lc-draft:";
const STASH_PREFIX = "lc-stash:";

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

/** Drop everything this pane kept (called when its tab is closed for good). */
export function clearDrafts(tabId: string): void {
  try {
    window.localStorage.removeItem(DRAFT_PREFIX + tabId);
    window.localStorage.removeItem(STASH_PREFIX + tabId);
  } catch {
    // best-effort
  }
}

// B2 — a restart that replaces the tab (model / effort change on a fresh session, T1877; the model
// picker's restart fallback) gives the new pane a NEW tab id, and everything above is keyed by tab
// id: the new composer opened empty and the old tab's draft was cleared with it. The restart now
// takes the composer's contents off the old tab and hands them to `openTab`, which puts them under
// the new id BEFORE the new pane mounts (the composer reads its draft once, at mount).

/** Everything the composer holds that a tab-replacing restart must carry over. */
export interface ComposerCarry {
  draft: string;
  stash: string[];
  attachments: { path: string; name: string; label?: string }[];
  /** B610 part 2: a message sent while another window held the session - it waits in the new pane's
   *  tray and goes by itself once the pane holds the session (the same drain as a start-up send). */
  queued?: { text: string; sessionId: string | null; attachmentPaths?: string[] };
}

/** Read this pane's unsent text, stash and queued attachments (nothing is removed). */
export function captureComposer(tabId: string): ComposerCarry {
  return {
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
      const id = key.startsWith(DRAFT_PREFIX) ? key.slice(DRAFT_PREFIX.length) : key.startsWith(STASH_PREFIX) ? key.slice(STASH_PREFIX.length) : null;
      if (id !== null && !keep.has(id)) stale.push(key);
    }
    stale.forEach((k) => store.removeItem(k));
  } catch {
    // best-effort
  }
}

/** A restored pane's composer from the previous run, taken off its old tab id (nothing when the
 *  pane had no draft or stash). The restore hands it to `openTab`, which puts it under the new id. */
export function carryFromPreviousRun(oldTabId: string | undefined): ComposerCarry | undefined {
  if (!oldTabId) return undefined;
  const draft = readDraft(oldTabId);
  const stash = readStash(oldTabId);
  if (!draft && !stash.length) return undefined;
  clearDrafts(oldTabId);
  return { draft, stash, attachments: [] };
}

/** Put a captured composer under a (new) pane's tab id. */
export function restoreComposer(tabId: string, carry: ComposerCarry): void {
  if (carry.draft) writeDraft(tabId, carry.draft);
  if (carry.stash.length) writeStash(tabId, carry.stash);
  if (carry.attachments.length) useAttachmentsStore.getState().restore(tabId, carry.attachments);
  const q = carry.queued;
  if (q) useQueueStore.getState().push(tabId, q.text, q.sessionId, undefined, q.attachmentPaths, true);
}
