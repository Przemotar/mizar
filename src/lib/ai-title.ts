// B708 (B636 family): a new pane took a background session's title. Claude Code's `ai-title` (and a
// `/rename`, forwarded in the same shape) names the session it belongs to; when the tail behind a
// pane reads another session's transcript in the same folder - a background session writing while
// the new one has written nothing yet - that title is not this pane's.

/** Does a title record belong to the pane's session? A record without a session id, or a pane with
 *  none yet, keeps the old behaviour (the title is taken). Pure. */
export function titleIsForPane(recordSessionId: unknown, paneSessionId: string | null | undefined): boolean {
  if (typeof recordSessionId !== "string" || !recordSessionId || !paneSessionId) return true;
  return recordSessionId === paneSessionId || (followed.get(paneSessionId)?.has(recordSessionId) ?? false);
}

/** B755: the conversations a pane's tail moved to (/clear, /branch, a background continuation:
 *  `session_cleared` / `session_branched` / `session_continued`), by the pane's spawn session id. */
const followed = new Map<string, Set<string>>();

/** The conversation the pane writes now: the last one it went on to, else its own session. */
export const conversationOf = (paneSessionId: string): string => [...(followed.get(paneSessionId) ?? [])].at(-1) ?? paneSessionId;

export function noteConversationFollowed(paneSessionId: string, conversationId: string): void {
  if (!paneSessionId || !conversationId) return;
  const set = followed.get(paneSessionId) ?? new Set<string>();
  set.delete(conversationId); // the last one stands last
  set.add(conversationId);
  followed.set(paneSessionId, set);
}
