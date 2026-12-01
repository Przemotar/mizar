// B708 (B636 family): a new pane took a background session's title. Claude Code's `ai-title` (and a
// `/rename`, forwarded in the same shape) names the session it belongs to; when the tail behind a
// pane reads another session's transcript in the same folder - a background session writing while
// the new one has written nothing yet - that title is not this pane's.

/** Does a title record belong to the pane's session? A record without a session id, or a pane with
 *  none yet, keeps the old behaviour (the title is taken). Pure. */
export function titleIsForPane(recordSessionId: unknown, paneSessionId: string | null | undefined): boolean {
  if (typeof recordSessionId !== "string" || !recordSessionId || !paneSessionId) return true;
  return recordSessionId === paneSessionId;
}
