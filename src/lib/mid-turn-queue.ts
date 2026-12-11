// T1875 (owner ruling s851 09:58-10:01) - Claude Code owns the mid-turn queue; the launcher mirrors it.
//
// A message sent while a turn runs goes to Claude Code, which queues it and takes it at its next
// pause. Until Claude Code's transcript says it went in, the launcher draws it in a TRAY above the
// composer, not in the conversation; then it appears in the conversation where it actually entered.
//
// The transcript's own record of that lifecycle, MEASURED on CC 2.1.281 (the owner's session
// 4dcadefe, 24.09, and `examples/queue_capture.rs`):
//   enqueue  {operation:"enqueue", content}  -> Claude Code has it in its queue
//   remove   {operation:"remove", content, reason:"absorbed_mid_turn"} + a `queued_command` attachment
//                                            -> it went INTO the running turn at a pause
//   dequeue  {operation:"dequeue"} (no text) -> the oldest queued item became the next turn
// A message withdrawn with Up (the tray's Edit) leaves no record at all.
//   popAll   {operation:"popAll", content}   -> B147, MEASURED on CC 2.1.296 (the owner's a73785eb,
//                                            2026-10-13 10:56:37): Claude Code moved its WHOLE queue
//                                            back into its input line; `content` is what it pulled.
//                                            Nothing went in. 3 such records on this machine.

import type { RenderedMessage } from "@/lib/claude-session";
import { normalizeUserEchoText } from "@/lib/message-reducers";
import { composerHoldsBubble } from "@/lib/stranded-send";
import { peerMessageKey } from "@/lib/cross-session-message";
import { PRODUCT } from "@/lib/product";
import { isTaskNotificationText } from "@/lib/task-notification";

/** The tray's two kinds, told apart by wording, icon and order (CC's on top). English UI. */
export const CC_QUEUED_LABEL = "Claude Code queue · goes in at the next pause";
export const HELD_LABEL = `Held by ${PRODUCT} · sends as a new message after this turn`;
/** B250 M2: typed while Claude Code still asked its start-up question. */
export const STARTUP_HELD_LABEL = `Held by ${PRODUCT} · sends by itself once the session has started`;
/** The note under a message that went into a running turn. */
export const INSERTED_NOTE = "inserted during the turn";

/** Claude Code's "send now" (ctrl+x ctrl+s). MEASURED: it moves the running step to the background
 *  and takes the queued message at once - nothing is interrupted. */
export const CC_SEND_NOW_KEYS = "\x18\x13";
export const CC_SEND_NOW_TITLE =
  "Claude Code moves the running step to the background and takes this message now (its ctrl+x ctrl+s); the step keeps running and reports when it ends";
/** Up pulls the queue back into Claude Code's input line (MEASURED: the running turn carries on);
 *  `inputClearKeys` (pty-auto-write) then empties it - B202: not Ctrl+U per line, which left all
 *  but the last line. */
export const CC_EDIT_KEYS = { pull: "\x1b[A" } as const;

export type QueueOp =
  | { op: "enqueue"; text: string }
  /** `withdrawn`: a reason other than `absorbed_mid_turn` - CC dropped it, it did not go in.
   *  MEASURED (CC 2.1.281): all 24 removes in the owner's 4dcadefe and the live check's one carry
   *  `reason: "absorbed_mid_turn"`; another reason is HYPOTHESIS (an older fixture says "cleared"). */
  | { op: "remove"; text: string; withdrawn: boolean }
  | { op: "dequeue" }
  | { op: "popAll"; text: string };

/** A `queue-operation` record, or null for anything else. */
export function parseQueueOp(event: unknown): QueueOp | null {
  if (!event || typeof event !== "object") return null;
  const e = event as { type?: unknown; operation?: unknown; content?: unknown; reason?: unknown };
  if (e.type !== "queue-operation") return null;
  const text = typeof e.content === "string" ? e.content : "";
  if (e.operation === "dequeue") return { op: "dequeue" };
  if (e.operation === "enqueue" && text.trim()) return { op: "enqueue", text };
  if (e.operation === "popAll" && text.trim()) return { op: "popAll", text };
  if (e.operation === "remove" && text.trim()) {
    const reason = typeof e.reason === "string" ? e.reason : "";
    return { op: "remove", text, withdrawn: reason !== "" && reason !== "absorbed_mid_turn" };
  }
  return null;
}

/** Claude Code's queue is first-in, first-out; a `dequeue` names no text, so the order is kept here
 *  per session (a notification can sit in the same queue ahead of his message). */
const ledgers = new Map<string, string[]>();

export function ledgerEnqueue(sessionId: string, text: string): void {
  const l = ledgers.get(sessionId) ?? [];
  l.push(normalizeUserEchoText(text));
  ledgers.set(sessionId, l);
}

/** Take `text` out of the ledger (a `remove`, or the tray's Edit). */
export function ledgerRemove(sessionId: string, text: string): void {
  const l = ledgers.get(sessionId);
  if (!l) return;
  const i = l.indexOf(normalizeUserEchoText(text));
  if (i >= 0) l.splice(i, 1);
}

/** The text a `dequeue` took (the oldest in the queue), or null when the ledger is empty. */
export function ledgerDequeue(sessionId: string): string | null {
  return ledgers.get(sessionId)?.shift() ?? null;
}

/** B147: Claude Code has `text` in its queue (its `enqueue` record came, nothing took it out yet). */
export function ledgerHas(sessionId: string, text: string): boolean {
  return ledgers.get(sessionId)?.includes(normalizeUserEchoText(text)) ?? false;
}

/** R38: a closed pane's ledger - it stayed in the map for the whole run. */
export function ledgerForget(sessionId: string): void {
  ledgers.delete(sessionId);
}

export function __resetQueueLedgerForTests(): void {
  ledgers.clear();
}

/** The conversation proper: everything but the messages still waiting in Claude Code's queue.
 *  B573 (d): a `dequeued` bubble (its row not written yet) is drawn after the records that follow
 *  it up to the next user row - Claude Code writes the `dequeue` before the finishing turn's last
 *  reply, and that reply belongs under the PREVIOUS prompt. */
export function conversationMessages(messages: RenderedMessage[]): RenderedMessage[] {
  const hasQueued = messages.some((m) => m.midTurn === "queued");
  const hasDequeued = messages.some((m) => m.midTurn === "dequeued");
  if (!hasQueued && !hasDequeued) return messages;
  const out = hasQueued ? messages.filter((m) => m.midTurn !== "queued") : [...messages];
  if (!hasDequeued) return out;
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i]!.midTurn !== "dequeued") continue;
    let j = i;
    while (j + 1 < out.length && out[j + 1]!.role !== "user") j++;
    if (j > i) out.splice(j, 0, out.splice(i, 1)[0]!);
  }
  return out;
}

/** B585 review (2): subagent reports still waiting in Claude Code's queue go into the conversation,
 *  in order, at its end - at the real turn end and when Claude Code drops one, so a report no
 *  dequeue placed never vanishes. Their own row, if it comes later, claims them (no copy). */
export function releaseQueuedReports(messages: RenderedMessage[]): RenderedMessage[] {
  const isReport = (m: RenderedMessage) => m.midTurn === "queued" && isTaskNotificationText(messageText(m));
  if (!messages.some(isReport)) return messages;
  const reports = messages.filter(isReport).map(({ midTurn: _gone, ...m }) => m);
  return [...messages.filter((m) => !isReport(m)), ...reports];
}

/** The messages waiting in Claude Code's queue, oldest first - the tray's. B585 (7): a queued
 *  subagent report waits out of the conversation too, but it is not his to edit or send now. */
export function queuedMessages(messages: RenderedMessage[]): RenderedMessage[] {
  return messages.filter((m) => m.midTurn === "queued" && !isTaskNotificationText(messageText(m)));
}

/** A message's words: its text blocks joined by newlines (any row shape that carries content blocks). */
export function messageText(m: { contentBlocks: readonly { type: string; text?: string }[] }): string {
  return m.contentBlocks
    .filter((b): b is { type: "text"; text: string } => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}

/** B147: how long a mid-turn send may sit in Claude Code's input line without its `enqueue` record
 *  before it counts as stranded. MEASURED on the owner's 10:56 incident: an enqueue lands within a
 *  second of the Enter; that send had none for 46 s, until the next send glued onto it. */
export const MID_TURN_ENQUEUE_WAIT_MS = 4000;

/**
 * T1875 Done-when 3: the turn is over and a message still waiting in the tray sits in Claude Code's
 * INPUT line (its queue came back into the input instead of going in) - the index of that bubble,
 * or -1. It then leaves the tray and the T1855 unsent card takes over.
 *
 * B147 (owner 2026-10-13, measured): MID-TURN too. A send whose Enter was lost while the turn was
 * busy never reached Claude Code's queue - no `enqueue` record (`enqueued` says no), its words still
 * in the input line - and the tray showed it waiting forever. Past MID_TURN_ENQUEUE_WAIT_MS it is
 * stranded as well; a message Claude Code did queue is never stranded while the turn runs.
 */
export function strandedQueuedIndex(
  messages: RenderedMessage[],
  composer: string | null,
  turnInProgress: boolean,
  midTurn?: { enqueued: (text: string) => boolean; now: number },
): number {
  if (!composer) return -1;
  if (turnInProgress && !midTurn) return -1;
  return messages.findIndex((m) => {
    if (m.midTurn !== "queued" || !composerHoldsBubble(messageText(m), composer)) return false;
    if (!turnInProgress) return true;
    return !midTurn!.enqueued(messageText(m)) && midTurn!.now - m.timestamp >= MID_TURN_ENQUEUE_WAIT_MS;
  });
}

/**
 * B600 (report 2026-11-22-2241): does a stranded tray message get ONE more Enter before it is called
 * unsent? Mid-turn always (B147). After the turn only when Claude Code never queued it: a send that
 * landed in the last second of a turn (its Stop hooks) lost its Enter and sat in the input line
 * with its `[Image #2]`, and was called unsent at once - the image was lost when he sent the words
 * again. Words Claude Code had queued and handed back (his Esc) stay unsent: an Enter would undo it.
 */
export function strandedNeedsEnter(turnInProgress: boolean, enqueued: boolean): boolean {
  return turnInProgress || !enqueued;
}

/** B147: what the tray's Remove does to a message from Claude Code's side.
 *  - `pull`: Claude Code has it queued - Up pulls its WHOLE queue into the input line and Ctrl+U
 *    empties it; the other queued messages (if any) go back to the launcher's box.
 *  - `clear-line`: it never reached the queue and its words sit in the input line - Ctrl+U.
 *  - `drop`: it is nowhere on Claude Code's side - only the tray row goes. */
export function trayRemovePlan(inCcQueue: boolean, inInputLine: boolean): "pull" | "clear-line" | "drop" {
  if (inCcQueue) return "pull";
  return inInputLine ? "clear-line" : "drop";
}

/** B147: the queued bubbles whose words are in what a `popAll` pulled back into the input line. */
export function poppedQueuedIds(messages: RenderedMessage[], popped: string): string[] {
  const hay = normalizeUserEchoText(popped);
  return messages
    .filter((m) => m.midTurn === "queued")
    .filter((m) => {
      const words = normalizeUserEchoText(messageText(m), m.attachmentPaths);
      return words !== "" && hay.includes(words);
    })
    .map((m) => m.id);
}

/** The queued bubble whose words `text` carries (oldest first), or -1. `orDequeued`: also one
 *  Claude Code took as its next turn whose own row is only now arriving (B573 (d)). */
export function findQueuedBubble(messages: RenderedMessage[], text: string, orDequeued = false): number {
  return messages.findIndex((m) => {
    if (m.midTurn !== "queued" && !(orDequeued && m.midTurn === "dequeued")) return false;
    // B45: the record carries the paths the composer appended (a folder too); the bubble does not.
    const needle = normalizeUserEchoText(text, m.attachmentPaths);
    return (
      normalizeUserEchoText(messageText(m)) === needle ||
      (!needle && (m.contentBlocks.some((b) => b.type === "image") || (m.attachmentPaths?.length ?? 0) > 0))
    );
  });
}

/**
 * The queued bubble at `idx` has gone in: it leaves the tray and lands at the END of the
 * conversation - where it entered, which is after everything the turn produced before the pause.
 * `inserted` = it went into the running turn (the note says so); otherwise it became a turn of its own.
 */
export function releaseQueued(messages: RenderedMessage[], idx: number, inserted: boolean): RenderedMessage[] {
  const m = messages[idx];
  if (!m || (m.midTurn !== "queued" && m.midTurn !== "dequeued")) return messages;
  const rest = messages.filter((_, i) => i !== idx);
  const { midTurn: _gone, ...base } = m;
  return [...rest, inserted ? { ...base, midTurn: "inserted" as const } : base];
}

/**
 * B833: Claude Code took `text` into the running turn and this pane holds no bubble for it - it was
 * queued before the pane opened (a restart or a reopen during a long step), and an absorbed message
 * gets no row of its own. His words go in where they entered; a report or another agent's message
 * has its own row. Unchanged when the conversation already shows those words.
 */
export function insertAbsorbed(messages: RenderedMessage[], text: string, at: number): RenderedMessage[] {
  const words = normalizeUserEchoText(text);
  if (!words || isTaskNotificationText(text) || peerMessageKey(text) !== null) return messages;
  if (messages.slice(-40).some((m) => m.role === "user" && normalizeUserEchoText(messageText(m), m.attachmentPaths) === normalizeUserEchoText(text, m.attachmentPaths))) return messages;
  return [...messages, { id: `absorbed-${at}-${messages.length}`, role: "user", contentBlocks: [{ type: "text", text }], timestamp: at, finalized: true, midTurn: "inserted" }];
}

/**
 * B573 (d), C42 (CC 2.1.329, MEASURED order): `dequeue` is written BEFORE the finishing turn's last
 * assistant record, and his row after it. The bubble leaves the tray now but is placed for good only
 * when its row comes (`releaseQueued` from the user-row path); until then the conversation draws it
 * after whatever the finishing turn still writes (`conversationMessages`).
 */
export function dequeueQueued(messages: RenderedMessage[], idx: number): RenderedMessage[] {
  const m = messages[idx];
  if (!m || m.midTurn !== "queued") return messages;
  const rest = messages.filter((_, i) => i !== idx);
  return [...rest, { ...m, midTurn: "dequeued" as const }];
}

/** B573 (d) review: a row claimed the bubble at `idx` (by any path - echo, slash command, paste); a
 *  `dequeued` one is placed for good there: at the end, where its row came. */
export function settleClaimed(messages: RenderedMessage[], idx: number): RenderedMessage[] {
  return messages[idx]?.midTurn === "dequeued" ? releaseQueued(messages, idx, false) : messages;
}

/** B583: one row claimed the bubbles at `idxs` together (two queued prompts taken as one turn).
 *  Each is marked as having its row; a `dequeued` one is placed for good at the end, in order. */
export function settleClaimedTogether(messages: RenderedMessage[], idxs: number[]): RenderedMessage[] {
  const ids = new Set(idxs.map((i) => messages[i]?.id).filter(Boolean));
  if (ids.size === 0) return messages;
  const claimed = messages.map((m) => (ids.has(m.id) ? { ...m, echoClaimed: true } : m));
  const moving = (m: RenderedMessage) => ids.has(m.id) && m.midTurn === "dequeued";
  if (!claimed.some(moving)) return claimed;
  const placed = claimed.filter(moving).map(({ midTurn: _gone, ...m }) => m);
  return [...claimed.filter((m) => !moving(m)), ...placed];
}

/** B573 (d) review, the backstop: a user row has come, so every `dequeued` bubble's turn has begun
 *  (its row may carry other words - a slash command's tags, `<bash-input>`, two queued prompts
 *  taken as one turn). All of them go to the end, in order, before that row lands. */
export function releaseDequeued(messages: RenderedMessage[]): RenderedMessage[] {
  if (!messages.some((m) => m.midTurn === "dequeued")) return messages;
  const waiting: RenderedMessage[] = [];
  const rest: RenderedMessage[] = [];
  for (const m of messages) {
    if (m.midTurn !== "dequeued") rest.push(m);
    else {
      const { midTurn: _gone, ...base } = m;
      waiting.push(base);
    }
  }
  return [...rest, ...waiting];
}
