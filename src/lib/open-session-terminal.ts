// B124 (owner report 2026-10-12 09:34: "I want the terminal from the session options to open as a
// detached window, not jump into the grid"). The pane menu's Terminal row used to dock the raw
// terminal as a grid tile beside the session (s837 point 22), which then popped out on request. It
// now opens the terminal's own window at once - the tile's own "own window" step, done first - and
// a tile of the same session already in the grid closes, so the terminal is in one place. The
// window's dock button still puts it into the grid when he wants it there.

import { openPtyDebugWindow } from "./ptydebug-window";
import { useTabsStore } from "@/stores/tabsStore";

export async function openSessionTerminal(sessionId: string): Promise<void> {
  await openPtyDebugWindow(sessionId);
  useTabsStore.getState().closeTerminalTiles(sessionId);
}
