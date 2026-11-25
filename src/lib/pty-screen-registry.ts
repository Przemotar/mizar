// B13 (report 2026-09-29) - a FRESH read of a session's screen, on demand.
//
// `PtyLiveStatus` owns the hidden xterm.js buffer and publishes parsed verdicts on its own poll.
// A driver that presses a key and must see what the TUI did next (the subagent-direct send) cannot
// wait for a store that is change-gated and backs off when idle, so the pane registers a reader
// here and the driver calls it after each key. One reader per session; unregistered on unmount.

export interface ScreenRead {
  /** the visible rows, top to bottom, as `translateToString(true)` gives them. */
  lines: string[];
  /** per row: its text is drawn dim (Claude Code's placeholder / suggestion). */
  dimRows: boolean[];
}

const readers = new Map<string, () => ScreenRead>();

export function registerScreenReader(sessionId: string, read: () => ScreenRead): () => void {
  readers.set(sessionId, read);
  return () => {
    if (readers.get(sessionId) === read) readers.delete(sessionId);
  };
}

/** `null` when no pane holds this session's buffer (nothing to drive against). */
export function readScreen(sessionId: string): ScreenRead | null {
  const read = readers.get(sessionId);
  return read ? read() : null;
}
