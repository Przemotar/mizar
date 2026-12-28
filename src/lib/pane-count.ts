// How many panes the grid shows, when the user asks for a number (the buttons in the left panel's foot). Panes are only put
// on the screen or taken off it: no session is started or ended.
import { isSessionTab, useTabsStore, type Tab } from "@/stores/tabsStore";
import { seenAt } from "@/stores/paneSignalStore";

export const PANE_COUNTS = [1, 2, 4, 6, 8] as const;

interface Grid {
  tabs: readonly Tab[];
  activeTabId: string | null;
  soloTabId: string | null;
}

/** How many panes are on the screen now. */
export const panesShown = (g: Grid): number => (g.soloTabId ? 1 : g.tabs.filter((t) => !t.minimized).length);

/** The button that stands for this many panes: the smallest grid that holds them. */
export const countOf = (shown: number): number => (shown === 0 ? 0 : (PANE_COUNTS.find((n) => n >= shown) ?? PANE_COUNTS.at(-1)!));

/** What to take off the screen and what to bring back for `n` panes: off goes what was looked at longest ago, back comes
 *  what was looked at last. The pane the user is in stays. */
export function planCount(g: Grid, n: number, looked: (tabId: string) => number = seenAt): { off: string[]; on: string[] } {
  const shown = g.tabs.filter((t) => !t.minimized);
  if (shown.length > n) {
    const others = shown.filter((t) => t.tabId !== g.activeTabId).sort((a, b) => looked(a.tabId) - looked(b.tabId));
    return { off: others.slice(0, shown.length - n).map((t) => t.tabId), on: [] };
  }
  const away = g.tabs.filter((t) => t.minimized && isSessionTab(t)).sort((a, b) => looked(b.tabId) - looked(a.tabId));
  return { off: [], on: away.slice(0, n - shown.length).map((t) => t.tabId) };
}

export function showPanes(n: number): void {
  const s = useTabsStore.getState();
  const active = s.activeTabId ?? s.tabs.find((t) => !t.minimized)?.tabId;
  if (n === 1) {
    if (active && !s.soloTabId && panesShown(s) > 1) s.toggleSolo(active);
    return;
  }
  if (s.soloTabId) s.toggleSolo(s.soloTabId);
  const { off, on } = planCount(s, n);
  for (const id of off) s.minimizeTab(id);
  for (const id of on) s.restoreTab(id);
  if (active && on.length) s.setActive(active); // the ones that came back do not take the keyboard
}
