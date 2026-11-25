// B295 (owner 2026-10-23: "when I drag a file onto a session's input box, or onto the session
// window at all, it gets added as an attachment"). The drop itself has worked since 0.1.33 (R19)
// but drew nothing, so he could not tell it exists. This is the drop-over state: WHICH pane's
// composer is the target while a drag carrying files is over the window (null = no drag). The
// composer of that pane draws the dashed target with "Drop to attach" (pane-input/PaneInput.tsx);
// use-file-drop.ts sets and clears it.

import { create } from "zustand";
import { useTabsStore } from "@/stores/tabsStore";

interface FileDropOverState {
  /** The pane whose composer is the drop target, or null when no file drag is over the window. */
  tabId: string | null;
  set: (tabId: string | null) => void;
}

export const useFileDropOverStore = create<FileDropOverState>((set) => ({
  tabId: null,
  set: (tabId) => set((s) => (s.tabId === tabId ? s : { tabId })),
}));

/**
 * The tab of the open pane under the point (`.lc-pane[data-pane-tab]`, PaneShell), or null when
 * the point is over no pane, is no point, or is over a minimized one (its composer is not drawn,
 * so a drop there would land nowhere visible).
 */
export function paneTabAt(x: number, y: number): string | null {
  if (typeof document.elementFromPoint !== "function") return null;
  // B299: an event without coordinates (a synthetic drop) makes elementFromPoint throw, and the
  // throw lost the drop; no point is "over no pane".
  let el: Element | null;
  try {
    el = document.elementFromPoint(x, y);
  } catch {
    return null;
  }
  const pane = el instanceof Element ? el.closest<HTMLElement>("[data-pane-tab]") : null;
  if (!pane || pane.hasAttribute("data-minimized")) return null;
  return pane.getAttribute("data-pane-tab");
}

/** The pane a drop at (x, y) goes to: the one under the cursor, else the focused one unless it is
 *  minimized (B299 (3): its composer is not drawn either, so the drop would land out of sight). */
export function dropTargetAt(x: number, y: number): string | null {
  const under = paneTabAt(x, y);
  if (under) return under;
  const { activeTabId, tabs } = useTabsStore.getState();
  if (!activeTabId) return null;
  return tabs.some((t) => t.tabId === activeTabId && t.minimized) ? null : activeTabId;
}
