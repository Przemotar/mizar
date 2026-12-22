// B124 (owner report 2026-10-12 09:34: "I want the terminal from the session options to open as a
// detached window, not jump into the grid"). The pane menu's Terminal row used to dock the raw
// terminal as a grid tile beside the session (s837 point 22), which then popped out on request. It
// now opens the terminal's own window at once - the tile's own "own window" step, done first - and
// a tile of the same session already in the grid closes, so the terminal is in one place. The
// window's dock button still puts it into the grid when he wants it there.

import { openPtyDebugWindow } from "./ptydebug-window";
import { openSessionInTerminal } from "./ipc/sessions";
import { useTabsStore } from "@/stores/tabsStore";

export async function openSessionTerminal(sessionId: string): Promise<void> {
  await openPtyDebugWindow(sessionId);
  useTabsStore.getState().closeTerminalTiles(sessionId);
}

/**
 * B909 (D0091, the user 2026-12-22): the pane menu's Terminal. The session opens as Claude Code itself in
 * the user's own terminal and the pane lets it go, as it does for a phone; a message sent in the pane
 * takes it back. A session that nothing can attach to (Claude Code does not run it in its background), or
 * a computer with no terminal Mizar knows, gets the window of the pane's own terminal as before.
 */
export async function openInTerminal(sessionId: string, workingDir: string): Promise<void> {
  const opened = await openSessionInTerminal(sessionId, workingDir).catch((e) => {
    console.warn("[terminal] the user's terminal did not open; showing the pane's own", e);
    return false;
  });
  if (!opened) return openSessionTerminal(sessionId);
  // a tile of the terminal the pane just let go of would hold one dead row
  useTabsStore.getState().closeTerminalTiles(sessionId);
}
