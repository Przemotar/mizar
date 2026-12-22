// T1756 / L13 point 2 — the message WAITING ROOM: a thought parked from the composer, kept for
// later, never sent by itself.
//
// His case (s843 19:10, the maintainer's words translated): sometimes a thought arrives and he wants to send it,
// but right then the agent is asking a question or a decision round is on, and he does not want to
// interrupt it - while losing the thought would be a waste. So: parking is always allowed (even
// while a question card blocks SENDING), and nothing ever leaves the room without a click.
//
// Storage. The same mechanism the composer's drafts use - `window.localStorage`, every access
// wrapped so a quota failure costs persistence and never a keystroke (see `draft-store.ts`) - but
// keyed by the SESSION id, not the tab id: the spec asks a resume to keep the room, and a resumed
// session reopens in a NEW tab with the SAME session uuid. Before a session exists the tab id is
// the fallback key, so a thought parked on a pane that is still starting is not lost either.
//
// This is deliberately NOT the Ctrl+S stash (`draft-store.ts`): the stash is a one-slot-at-a-time
// undo for the field, LIFO, no list and no per-item action. The waiting room is a list he reads and
// picks from.

import { isImagePath } from "@/lib/image-record";

export const ROOM_PREFIX = "lc-waiting-room:";

// L16 point 1 (owner, s845 10:34) - a parked message keeps ITS OWN attachments.
//
// The defect: parking stored the TEXT only, and the images stayed in the pane's composer queue. So
// the next message he sent took them with it - the screenshot went out attached to a sentence it
// had nothing to do with, and the parked thought it belonged to was left with nothing. That is a
// data-integrity failure (the wrong message was sent), not a cosmetic one.
//
// What an attachment needs to survive `localStorage` is its PATH (what the session is given), its
// name and the chip's label. The bytes are already on disk - a pasted image is saved to a file
// before it ever becomes a chip - so nothing here is a copy of the image.
export interface ParkedAttachment {
  path: string;
  name: string;
  /** What the chip SAYS, when that differs from the file name (`[Image #1]`). */
  label?: string;
}

export interface ParkedMessage {
  id: string;
  text: string;
  /** Epoch ms, for the "parked 12 min ago" label and for ordering. */
  parkedAt: number;
  /** Files parked WITH this message; sent together on Send, returned to the composer by Edit. */
  attachments?: ParkedAttachment[];
}

/** The storage key for a pane: its session id while it has one, its tab id before that. */
export function waitingRoomKey(sessionId: string | null | undefined, tabId: string): string {
  return sessionId && sessionId.trim() ? sessionId : tabId;
}

function isAttachment(v: unknown): v is ParkedAttachment {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.path === "string" && typeof o.name === "string";
}

function isParked(v: unknown): v is ParkedMessage {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== "string" || typeof o.text !== "string" || typeof o.parkedAt !== "number") {
    return false;
  }
  // A room written by an older build has no `attachments` key at all, and a half-written one may
  // carry anything: an item is kept, its unreadable attachments are not.
  if (o.attachments !== undefined && !Array.isArray(o.attachments)) return false;
  return true;
}

/** Everything parked for this key, NEWEST FIRST (the order the list shows). */
export function readWaitingRoom(key: string): ParkedMessage[] {
  try {
    const raw = window.localStorage.getItem(ROOM_PREFIX + key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isParked)
      .map((i) => ({ ...i, attachments: (i.attachments ?? []).filter(isAttachment) }))
      .sort((a, b) => b.parkedAt - a.parkedAt);
  } catch {
    return [];
  }
}

function writeWaitingRoom(key: string, items: ParkedMessage[]): ParkedMessage[] {
  try {
    if (items.length) window.localStorage.setItem(ROOM_PREFIX + key, JSON.stringify(items));
    else window.localStorage.removeItem(ROOM_PREFIX + key);
  } catch {
    // best-effort: the list in memory is still correct for this run
  }
  return items;
}

/**
 * Park a thought and whatever was attached to it. Empty text with no attachment is not a thought;
 * an image with no words is (it is exactly what the composer would have sent). Returns the room,
 * newest first.
 */
export function park(
  key: string,
  text: string,
  attachments: ParkedAttachment[] = [],
  now: number = Date.now(),
): ParkedMessage[] {
  if (!text.trim() && attachments.length === 0) return readWaitingRoom(key);
  const item: ParkedMessage = {
    id: `park-${now}-${Math.random().toString(36).slice(2, 8)}`,
    text,
    parkedAt: now,
    attachments,
  };
  return writeWaitingRoom(key, [item, ...readWaitingRoom(key)]);
}

/** B902: the items `ids` of one room into another: a session went on as another conversation. */
export function moveParked(from: string, to: string, ids: string[]): void {
  const moving = readWaitingRoom(from).filter((i) => ids.includes(i.id));
  if (moving.length === 0) return;
  writeWaitingRoom(from, readWaitingRoom(from).filter((i) => !ids.includes(i.id)));
  writeWaitingRoom(to, [...moving, ...readWaitingRoom(to)]);
}

/** Take an item OUT of the room (send / delete both end here). Returns the remaining room. */
export function unpark(key: string, id: string): ParkedMessage[] {
  return writeWaitingRoom(
    key,
    readWaitingRoom(key).filter((i) => i.id !== id),
  );
}

/**
 * L16 point 1 + owner ruling 09:38 ("a parked message must not show the thumbnail of the image
 * attached to it"): the row states WHAT rides along, and no more. "1 image" / "2 images" when they
 * all are, "1 file" when none is, a plain count when they are mixed. Null = nothing attached.
 */
export function parkedAttachmentChip(attachments: ParkedAttachment[] | undefined): string | null {
  const n = attachments?.length ?? 0;
  if (!n) return null;
  const images = attachments!.filter((a) => isImagePath(a.path)).length;
  if (images === n) return n === 1 ? "1 image" : `${n} images`;
  if (images === 0) return n === 1 ? "1 file" : `${n} files`;
  return `${n} attachments`;
}
