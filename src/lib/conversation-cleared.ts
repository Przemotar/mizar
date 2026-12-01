// B483: `/clear` starts a NEW conversation in the same Claude Code process (measured on 2.1.319:
// a new session id, a new transcript beside the old one). The launcher's tail follows the process
// and sends `system/session_cleared` (sessions/pty_io.rs); the pane clears what it shows, as Claude
// Code clears its screen, and says what happened. A `/clear` typed in the composer already cleared
// the pane and said so a moment before the tail sees the switch: that one is not repeated.

/** How long after a composer `/clear` the tail's switch counts as that same clear. */
export const LOCAL_CLEAR_WINDOW_MS = 15_000;

const localClears = new Map<string, number>();

/** The composer sent `/clear` in this pane (and already cleared the view). */
export function markLocalClear(sessionId: string, now: number = Date.now()): void {
  localClears.set(sessionId, now);
}

/** True once for a switch that follows the pane's own `/clear`; the mark is used up. */
export function takeLocalClear(sessionId: string, now: number = Date.now()): boolean {
  const at = localClears.get(sessionId);
  localClears.delete(sessionId);
  return at !== undefined && now - at >= 0 && now - at <= LOCAL_CLEAR_WINDOW_MS;
}

/** What the pane says when the conversation was cleared from outside the composer (a plugin, or
 *  `/clear` typed in Raw terminal). */
export function conversationClearedNotice(was: string, now: string): string {
  const short = (id: string) => (id ? id.slice(0, 8) : "?");
  return (
    `⎯ /clear: Claude Code started a new conversation in this session (${short(now)}). ` +
    `The earlier one stays in Resume as ${short(was)}.`
  );
}

/** B736 (2.1.332): `/branch` forked the conversation and Claude Code went on in the new session; the
 *  pane keeps what it shows (the branch starts with the same messages) and says how to go back. */
export function conversationBranchedNotice(was: string, now: string): string {
  const short = (id: string) => (id ? id.slice(0, 8) : "?");
  return (
    `⎇ /branch: this pane now holds the branch ${short(now)}; the conversation so far is in it. ` +
    `The original stays in Resume as ${short(was)}.`
  );
}

/** The composer's own notice for `/clear`. */
export const LOCAL_CLEAR_NOTICE =
  "⎯ /clear: Claude Code starts a new conversation in this session; the earlier one stays in Resume. To END the session, use /exit.";
