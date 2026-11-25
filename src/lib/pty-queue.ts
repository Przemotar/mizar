// T1875 (owner s851 09:50) - Claude Code's OWN mid-turn queue, read from its screen.
//
// MEASURED on CC 2.1.281 (`tui-fixtures/cc-queued-2.1.281.txt`, `examples/queue_capture.rs`): a
// message typed + Enter while a turn runs is drawn in the conversation area as its own prompt row
// with CC's hint under it, and CC's composer shows a hint instead of text:
//
//   ❯ Also tell me what 2+2 is.
//     ctrl+x ctrl+s to send now
//   ...
//   ❯ Press up to edit queued messages          <- the composer row
//
// What "send now" does, measured with the same probe: Claude Code moves the running step (a Bash
// command) to the BACKGROUND and answers the queued message at once; nothing is interrupted, the
// backgrounded command reports when it finishes. The transcript carries the rest of the lifecycle
// (`queue-operation` enqueue -> remove + a `queued_command` attachment when it goes into the running
// turn, or dequeue when it becomes the next turn), which is what moves a tray item into the
// conversation; this parser is the live half, for the seconds before CC writes anything.

/** CC's composer placeholder while something is queued. A literal in the 2.1.281 binary. */
export const CC_QUEUE_COMPOSER_HINT = "Press up to edit queued messages";

/** The hint row under a queued message. Composed at runtime (key binding + "to send now"). */
const SEND_NOW_ROW = /^\s+\S.*\bto send now\s*$/;

export interface CcQueueScreen {
  /** The queued messages as drawn, oldest first (a wrapped message is joined with spaces). */
  messages: string[];
}

/** Is this composer text CC's own queue hint rather than anything typed or suggested? */
export function isCcQueueHint(text: string | null | undefined): boolean {
  return !!text && text.trim().startsWith(CC_QUEUE_COMPOSER_HINT);
}

/**
 * Claude Code's queue as drawn on this screen, or null when nothing is queued.
 *
 * The queued block is the run of rows directly above the `... to send now` hint, up to the blank
 * row that separates it from the turn above; each `❯ ` row starts a message and an indented row
 * continues the one before (a long message wraps). With the composer hint on screen but no block
 * (the block scrolled away), the queue is known to be non-empty but unreadable: `messages: []`.
 */
export function parseCcQueue(lines: string[]): CcQueueScreen | null {
  let hintAt = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (SEND_NOW_ROW.test(lines[i] ?? "")) {
      hintAt = i;
      break;
    }
  }
  if (hintAt < 0) {
    return lines.some((l) => l.includes(CC_QUEUE_COMPOSER_HINT)) ? { messages: [] } : null;
  }
  const rows: string[] = [];
  for (let i = hintAt - 1; i >= 0; i--) {
    const row = lines[i] ?? "";
    if (!row.trim()) break;
    if (SEND_NOW_ROW.test(row)) continue; // a second queued message's own hint
    rows.unshift(row);
  }
  const messages: string[] = [];
  for (const row of rows) {
    const m = /^❯\s?(.*)$/.exec(row);
    if (m) messages.push(m[1]!.trim());
    else if (messages.length > 0) messages[messages.length - 1] += ` ${row.trim()}`;
  }
  return { messages: messages.filter(Boolean) };
}
