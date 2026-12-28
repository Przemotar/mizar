// B628 (T3 plan, his pick 2026-11-24: variant 2, Inbox; the picked mockup): the Open sessions
// list answers "what came back to me". Groups, in this order:
//  - Pinned (B928, D0096): what he starred, whatever its state, in the list's order;
//  - Came back to you: what waits for him (a permission, a question, his turn, an error, a limit),
//    the newest return first, one status word each (the header's words, B217);
//  - N working: folded into one row that carries the band;
//  - Seen: quiet rows, the most recently looked-at first;
//  - Older than a day (B928): quiet that long and not on screen, folded;
//  - settled: folded at the end;
//  - Muted (B934, D0101): the sessions of the projects he muted, folded last; one that asks him
//    something joins Came back to you as any other.
// "your turn" and "failed" clear once he has seen the row; a permission or a question stays until
// answered. Settle takes a row out of the list until it comes back to him again (D0033: only Settle;
// the same rules for a session with and without a pane). Pure; stores/inboxStore.ts holds the marks.

import type { AttentionState } from "@/lib/attention-state";

export type InboxGroup = "back" | "working" | "seen";

export interface InboxMarks {
  /** When each row was settled (ms). */
  settled: Record<string, number>;
  /** Error rows he has opened since they failed ("failed" clears once seen). */
  errorSeen: Record<string, boolean>;
}

export const NO_MARKS: InboxMarks = { settled: {}, errorSeen: {} };

/** Where a row goes by its attention state alone. */
export function inboxGroup(a: AttentionState | undefined, errorSeen = false): InboxGroup {
  if (!a) return "seen";
  if (a.kind === "needs-you" || a.kind === "limit") return "back";
  if (a.kind === "error") return errorSeen ? "seen" : "back";
  if (a.kind === "working" || a.kind === "background" || a.kind === "starting") return "working";
  return "seen";
}

/** When the row's present state began (ms); 0 when unknown. */
export function since(a: AttentionState | undefined, now: number): number {
  return a && a.ageMs !== null ? now - a.ageMs : 0;
}

/** A settled row stays out until it comes back to him again: a wait that began after the settle. */
export function isSettled(at: number | undefined, a: AttentionState | undefined, now: number): boolean {
  if (at === undefined) return false;
  return !(inboxGroup(a) === "back" && since(a, now) > at);
}

export interface InboxItem {
  key: string;
  attention?: AttentionState;
  /** When he last looked at it (ms). */
  seenAt: number;
  pinned?: boolean;
  /** How long nothing happened in it (ms); null = unknown. */
  idleMs?: number | null;
  /** B934: its project is muted. */
  muted?: boolean;
  /** Its pane is in the grid: never folded away as old. */
  onScreen?: boolean;
}

/** B928: a quiet session leaves the open list for the "Older than a day" fold. */
const OLD_MS = 24 * 3600_000;

export interface InboxLayout<T> {
  pinned: T[];
  old: T[];
  back: T[];
  working: T[];
  seen: T[];
  settled: T[];
  muted: T[];
}

export type InboxGroupName = keyof InboxLayout<InboxItem>;

/** B934: what a muted project may light for: a question or a permission, nothing else. */
export const asksHim = (a: AttentionState | undefined): boolean => a?.kind === "needs-you" && a.why === "decision";

/** The rows in their groups and orders. Working keeps the given (grid) order. */
export function arrangeInbox<T extends InboxItem>(rows: readonly T[], marks: InboxMarks, now: number): InboxLayout<T> {
  const out: InboxLayout<T> = { pinned: [], back: [], working: [], seen: [], old: [], settled: [], muted: [] };
  for (const r of rows) {
    const group = inboxGroup(r.attention, marks.errorSeen[r.key] === true);
    if (r.pinned) out.pinned.push(r);
    else if (r.muted && !asksHim(r.attention)) out.muted.push(r);
    else if (isSettled(marks.settled[r.key], r.attention, now)) out.settled.push(r);
    else if (group === "seen" && !r.onScreen && (r.idleMs ?? 0) >= OLD_MS) out.old.push(r);
    else out[group].push(r);
  }
  out.back.sort((a, b) => since(b.attention, now) - since(a.attention, now));
  out.seen.sort((a, b) => b.seenAt - a.seenAt);
  out.old.sort((a, b) => (a.idleMs ?? 0) - (b.idleMs ?? 0));
  return out;
}

/** A finished turn of a session no pane shows lights in Came back to you at most this long. */
const DONE_LIGHT_MS = 6 * 3600_000;

/**
 * I0038: a session no pane shows, as the attention its row joins the groups with - the same rules
 * as a pane's row (Settle included): working, a decision waiting, a finished turn he has not opened
 * (for 6 h at most), else quiet. `state` is the one vocabulary of Rust's cc_status.
 */
export function detachedAttention(state: string | null, lastActivityMs: number | null, seenAt: number, now: number): AttentionState {
  const ageMs = lastActivityMs === null ? null : now - lastActivityMs;
  if (state === "working") return { kind: "working", ageMs, word: "working", label: "working", title: "Working" };
  if (state === "needs-you") return { kind: "needs-you", why: "decision", ageMs, word: "needs you", label: "needs you", title: "Waits for you" };
  if (state === "done" && lastActivityMs !== null && lastActivityMs > seenAt && ageMs! < DONE_LIGHT_MS) {
    return { kind: "needs-you", why: "your-turn", ageMs, word: "your turn", label: "your turn", title: "Claude finished - your turn" };
  }
  return { kind: "quiet", ageMs, word: "", label: "", title: "" };
}
