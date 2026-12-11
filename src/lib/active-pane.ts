// B836: the active pane is always one he can see. Two ways it was not: in Full window another pane was
// made active (its sidebar row, Ctrl+2, a new session) while it stood parked out of sight, so nothing
// happened on screen and his keys went there; and a closed pane's place went to one in the dock.

import type { Tab } from "@/stores/tabsStore";

/** The pane that becomes active when the active one goes: the last one on screen, never a docked one. */
export const lastVisible = (tabs: readonly Pick<Tab, "tabId" | "minimized">[]): string | null => tabs.filter((t) => !t.minimized).at(-1)?.tabId ?? null;

interface Focus {
  activeTabId: string | null;
  soloTabId: string | null;
}

/** Full window has to move onto the active pane: another one was just made active. */
export const soloFor = (now: Focus, before: Focus): boolean =>
  now.soloTabId !== null && now.activeTabId !== null && now.activeTabId !== before.activeTabId && now.activeTabId !== now.soloTabId;
