// B575 (owner report 2026-11-20): he typed in the left pane while the B554 ring stood on another one.
// A Claude Code pane became active only when it was opened or picked (sidebar, toast, palette), never
// on a click inside it (B59 knew this and pointed the report at the pane last pressed in). Now going
// into a pane - a pointer press anywhere in it, or keyboard focus landing in it (Tab, a shortcut) -
// makes it the active pane, so the ring and "the pane you are in" are the same thing.

import { notePaneInteraction } from "@/lib/report-events";
import { noteSeen } from "@/stores/paneSignalStore";
import { useTabsStore } from "@/stores/tabsStore";

export function enterPane(tabId: string): void {
  const s = useTabsStore.getState();
  if (s.activeTabId !== tabId && s.tabs.some((t) => t.tabId === tabId)) s.setActive(tabId);
}

/** The handlers a pane's root element carries. */
export function paneEnterProps(tabId: string) {
  return {
    onPointerDownCapture: () => {
      notePaneInteraction(tabId);
      noteSeen(tabId);
      enterPane(tabId);
    },
    onFocusCapture: () => enterPane(tabId),
  };
}
