// T1813 (owner s848 23:44) - a send that never left claude's input line.
//
// What he saw: his message was written into the terminal but not submitted (Claude Code read the
// trailing backslash + Enter as a newline), and the pane showed "running" with a long-turn
// warning for five minutes. The launcher HAD both halves of the evidence - the bubble was
// `unknown` (the transcript never recorded it) and the TUI composer mirror showed the same text
// still sitting in claude's input line - but nothing joined them, so the spinner kept the lie.
//
// The rule: a launcher-painted bubble the session has not confirmed, whose text is still in
// claude's own input line, was NOT sent. The pane says so and does not show a running turn.

/** Compare on words only: whitespace collapsed, backslashes dropped (Claude Code removes the one it
 *  turned into a newline, so the input line reads `kod` where the bubble reads `kod\`). */
function norm(text: string): string {
  return text.replace(ATTACHMENT_PLACEHOLDER_RE, " ").replace(/\\/g, "").replace(/\s+/g, " ").trim();
}

/** T1855 (owner s850 20:56): Claude Code draws an attached image or a long paste as a placeholder
 *  in its input line (`[Image #6]Jest.  co mam tu wpisac?`); the bubble never carries it, so the
 *  line did not match its own message and a stranded send with an image showed a running turn. */
const ATTACHMENT_PLACEHOLDER_RE = /\[(?:Image|Pasted text)\b[^\]]*\]/g;

/** T1855: how long after the one extra Enter the input line may still hold the message before the
 *  send is called unsent. Claude Code clears its input line on submit within a repaint or two. */
export const STRANDED_ENTER_WAIT_MS = 3000;

/** T1855: what to do about a stranded bubble. The first time: ONE more Enter (the input line
 *  already shows the whole message, which is when an Enter can land); after that: unsent. */
export function strandedStep(alreadyRetried: boolean): "enter" | "unsent" {
  return alreadyRetried ? "unsent" : "enter";
}

/** B75 (report 2026-10-06 15:26): how long after its send an image-only bubble may still be joined
 *  to an input line of placeholders. Such a line carries no words to tell one send from another, so
 *  the join is kept to the send that just happened (it turns `unknown` after DELIVERY_GRACE_MS); a
 *  `[Image #N]` the operator leaves in the input later is his draft, not this bubble. */
export const ATTACHMENT_ONLY_JOIN_MS = 30_000;

/** True when `composer` (claude's input line) holds the text of the bubble. The input line may be
 *  cut to its first visual row, so a composer that is a PREFIX of the bubble also counts - but only
 *  once it is long enough to be the bubble's words and not a coincidence.
 *
 *  B75: a bubble with no words and `attachments` > 0 (an image sent alone) is held by an input line
 *  made of placeholders only (`[Image #2]`). Before, the empty bubble text never matched anything,
 *  so the stranded send got no Enter, no "not sent", and the spinner ran on. */
export function composerHoldsBubble(bubbleText: string, composer: string | null, attachments = 0): boolean {
  if (!composer) return false;
  const b = norm(bubbleText);
  const c = norm(composer);
  if (!b && attachments > 0) return !c && new RegExp(ATTACHMENT_PLACEHOLDER_RE.source).test(composer);
  if (!b || !c) return false;
  if (b === c) return true;
  if (c.length < Math.min(12, b.length)) return false;
  return b.startsWith(c) || c.startsWith(b);
}

export interface DeliveryEntryView {
  bubbleId: string;
  state: "pending" | "unknown" | "delivered" | "unsent" | "blocked" | "unknown-command" | "refused";
  text: string;
  /** B75: how many attachments the message carried (their paths are not in `text`). */
  attachments?: number;
  sessionId: string;
  at: number;
}

/** The bubble (newest first) of `sessionId` that is unconfirmed and still sitting in claude's
 *  input line, or null. `pending` is not enough: our own submit parks the text in the input line
 *  for ~350 ms before the CR, and the confirmation normally lands inside the grace period. */
export function findStrandedBubble(
  entries: DeliveryEntryView[],
  sessionId: string,
  composer: string | null,
  now: number = Date.now(),
): string | null {
  if (!composer) return null;
  const mine = entries
    .filter((e) => e.sessionId === sessionId && e.state === "unknown")
    .sort((a, b) => b.at - a.at);
  for (const e of mine) {
    const attachmentOnly = !norm(e.text) && (e.attachments ?? 0) > 0;
    if (attachmentOnly && now - e.at > ATTACHMENT_ONLY_JOIN_MS) continue;
    if (composerHoldsBubble(e.text, composer, e.attachments)) return e.bubbleId;
  }
  return null;
}
