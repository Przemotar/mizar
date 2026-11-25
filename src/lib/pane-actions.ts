// B72 (owner 2026-10-06): the actions a pane offers, in one place, because they are reached from
// three doors - the pane's ⋯ menu, the Ctrl+K palette and the keyboard (Alt+↑ / Alt+↓). The pane
// that owns the conversation performs them: the export and the jumps go out as events scoped by
// session id (StreamView / Messages listen for their own session), as they did from the menu.

import { useTabsStore, type SidePanelKind, type Tab } from "@/stores/tabsStore";

/** Scroll this session's list to the previous / next message the operator wrote. */
export function jumpUserMessage(sessionId: string, dir: "prev" | "next"): void {
  window.dispatchEvent(new CustomEvent("lc-jump-user-msg", { detail: { sessionId, dir } }));
}

/** The conversation as Markdown: a `.md` download, or the clipboard. */
export function exportConversation(sessionId: string, mode: "download" | "copy"): void {
  window.dispatchEvent(new CustomEvent("lc-export-conversation", { detail: { sessionId, mode } }));
}

export function hasSidePanel(tab: Tab, kind: SidePanelKind): boolean {
  return (tab.sidePanels ?? []).some((p) => p.kind === kind);
}

/** Open or close ONE side panel of a pane; the others stay as they are. */
export function toggleSidePanel(tab: Tab, kind: SidePanelKind): void {
  const tabs = useTabsStore.getState();
  if (hasSidePanel(tab, kind)) tabs.removeSidePanel(tab.tabId, kind);
  else tabs.addSidePanel(tab.tabId, { kind, order: tab.sidePanels?.length ?? 0 });
}
