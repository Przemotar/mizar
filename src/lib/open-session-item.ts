// A click on a session of the list, and Ctrl/Cmd+J, which goes to the next one that waits.
import { BACKGROUND_CHANGED_EVENT } from "@/lib/background-sessions";
import { restoreFromDock } from "@/lib/dock-flight";
import { openSessionInPane } from "@/lib/open-session";
import { sessionListNow, waitingItems, type SessionItem } from "@/lib/session-list";
import { useInboxStore } from "@/stores/inboxStore";
import { noteSeen } from "@/stores/paneSignalStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

/** Go to a pane: a minimized one comes back to its place, any other lights up where it is. */
export function focusSession(tab: Tab): void {
  if (tab.minimized) restoreFromDock(tab.tabId);
  else useTabsStore.getState().landOn(tab.tabId);
}

/** Show a session: its pane, or a pane for it (another program's is only watched). */
export async function openSessionItem(item: SessionItem): Promise<void> {
  if (item.attention.kind === "error") useInboxStore.getState().noteErrorSeen(item.key);
  if (item.tab) return focusSession(item.tab);
  const row = item.detached!;
  noteSeen(row.uuid);
  if (row.kind === "outside" && row.machine) return useTabsStore.getState().openWatch(row.machine, item.agentId ?? "", item.name);
  await openSessionInPane(row.uuid, row.cwd);
  window.dispatchEvent(new Event(BACKGROUND_CHANGED_EVENT));
}

/** The next session that waits: first the ones on the screen, so nothing moves while one of them waits. */
export function goToNextWaiting(): void {
  const waits = waitingItems(sessionListNow());
  const order = [...waits.filter((i) => i.onScreen), ...waits.filter((i) => !i.onScreen)];
  const at = order.findIndex((i) => i.key === useTabsStore.getState().activeTabId);
  const next = order[(at + 1) % order.length];
  if (next) void openSessionItem(next);
}
