// B215 (owner report 2026-10-16 21:54, MEASURED on Claude Code 2.1.302 with the cc-update probe):
// Esc right after a send, before any reply, makes Claude Code rewind the turn and put the text back
// into ITS input line. The launcher kept "Interrupt sent · waiting for confirmation…" (no record
// ever confirms a rewind), the bubble stayed, and the edited resend was typed after the restored
// text: Claude Code got both glued together ("...per line.Write the numbers..."). Owner: behave as
// Claude Code does - the message comes back into the input box, and a resend goes once.
//
// (Esc with a message in Claude Code's own queue is a different case, also measured: it interrupts
// and sends the queued message at once; nothing comes back, so nothing here fires.)

import type { RenderedMessage } from "@/lib/claude-session";

/** How long after an Esc the input line is watched for the restored text. */
export const INTERRUPT_RESTORE_WINDOW_MS = 3000;

/** B250 B6 (QA run C34): an Esc 400 ms after a send found the message still in Claude Code's input
 *  line - our own submit parks it there ~350 ms before the Enter - and called it a rewind; Claude Code
 *  answered in full and the bubble was gone. A send younger than this, whose text never left the
 *  input line after the Esc, is not taken for a rewind. */
export const SUBMIT_SETTLE_MS = 1000;

/** B250 B6: may the text now in the input line be read as Claude Code's rewind of `sentAt`'s send?
 *  Yes once the line was seen empty after the Esc, when the send had settled before it, or when Claude
 *  Code had taken this very message by then (`takenAt`: its first sign, B853), for then it had left the
 *  line: 2.1.358 puts it back before the first look, and an Esc 0.8 s after the send left the bubble
 *  waiting for good. Never once a reply to it is in the conversation. */
export function rewindProven(o: { sentAt: number; escAt: number; sawEmptyAfterEsc: boolean; replied: boolean; takenAt?: number }): boolean {
  if (o.replied) return false;
  const taken = o.takenAt !== undefined && o.takenAt >= o.sentAt && o.takenAt <= o.escAt;
  return o.sawEmptyAfterEsc || taken || o.escAt - o.sentAt >= SUBMIT_SETTLE_MS;
}

/** B250 B6: has an assistant reply followed this bubble? */
export function repliedAfter(messages: RenderedMessage[], bubbleId: string): boolean {
  const at = messages.findIndex((m) => m.id === bubbleId);
  return at >= 0 && messages.slice(at + 1).some((m) => m.role === "assistant");
}

export const INTERRUPT_PENDING_TEXT = "⎯ Interrupt sent · waiting for confirmation…";
export const INTERRUPT_RESTORED_TEXT = "⎯ Interrupted before a reply · your message is back in the box";

const squash = (s: string) => s.replace(/\s+/g, "");

/**
 * The text to hand back to the launcher's box, or null. `typed` is what Claude Code's input line
 * holds now (the screen's composer, wrapped rows joined), `lastSent` the launcher's last message to
 * this session; `cut`: `typed` is only its first paragraph (B891). Whitespace is ignored for the match because the screen re-wraps the text.
 */
export function restoredAfterInterrupt(typed: string | null, lastSent: string | null, cut = false): string | null {
  if (!typed || !lastSent) return null;
  const t = squash(typed);
  const s = squash(lastSent);
  if (!t || !s) return null;
  if (t === s) return lastSent;
  if (cut && s.startsWith(t)) return lastSent;
  // more than the message came back (an earlier line he typed, a queue): hand back what is there
  if (t.includes(s)) return typed;
  return null;
}

/** The last bubble the launcher painted for its own send to this pane, or null. */
export function lastLocalSend(messages: RenderedMessage[]): RenderedMessage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "user" && m.id.startsWith("user-local-")) return m;
  }
  return null;
}

/** The rewound turn leaves the view: its bubble and the pending note go, one line says what happened. */
export function withdrawRewoundSend(messages: RenderedMessage[], bubbleId: string): RenderedMessage[] {
  const at = messages.findIndex((m) => m.id === bubbleId);
  if (at < 0) return messages;
  const isPending = (m: RenderedMessage) =>
    m.role === "system" && m.contentBlocks.some((b) => b.type === "system" && b.text === INTERRUPT_PENDING_TEXT);
  return messages.filter((m, i) => i !== at && !(i > at && isPending(m)));
}
