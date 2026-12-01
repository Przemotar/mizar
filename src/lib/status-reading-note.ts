// B675 (MEASURED 27.11: of 14 background sessions only the 4 whose claude process carries Mizar's
// per-spawn statusLine shim wrote readings): Claude Code sends its status-line JSON only to the command
// set when it started, and an attach does not restart it - a session started outside Mizar (another
// agent, the phone, `claude --bg`) never reports Claude Code's own context share, window or cost here.
// The pane already falls back to the transcript's figures; this line says so in the ctx tooltip.

/** The ctx tooltip's line when Claude Code's status line has not reported for this session ("" when it
 *  has). B338: a settings file with disableAllHooks: true turns it off too. B675: once the session has
 *  replied, the likely reason is that it was started outside Mizar. */
export function noReadingNote(hasReading: boolean, repliesSeen: boolean): string {
  if (hasReading) return "";
  const base =
    "\nNo status-line reading from Claude Code for this session yet. A settings file with disableAllHooks: true turns Claude Code's status line off as well, and then none comes.";
  if (!repliesSeen) return base;
  return (
    base +
    " A session started outside Mizar (another agent, your phone, claude --bg) keeps the status line it " +
    "started with, so it never reports here: the figure above is read from the transcript, and no cost is shown."
  );
}
