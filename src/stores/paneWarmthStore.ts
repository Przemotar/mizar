// B217 review (SPEC § 7): the warmth each pane DRAWS, published by PaneShell, so the taskbar / Dock
// count is exactly the panes that are warm on screen - never a second reading of the same signals
// (which disagreed: a seen turn counted, the active pane in a background window not, a warm
// subagent pane not). A pane clears its entry when it unmounts (the tab closes).

import { create } from "zustand";

interface PaneWarmthState {
  /** tabId -> the warm level the pane draws (0 = plain; 0.4 / 0.6 settled; 1 arriving). */
  levelByTab: Record<string, number>;
  setLevel: (tabId: string, level: number) => void;
  clear: (tabId: string) => void;
}

export const usePaneWarmthStore = create<PaneWarmthState>((set, get) => ({
  levelByTab: {},
  setLevel: (tabId, level) => {
    if (get().levelByTab[tabId] === level) return;
    set((s) => ({ levelByTab: { ...s.levelByTab, [tabId]: level } }));
  },
  clear: (tabId) => {
    if (!(tabId in get().levelByTab)) return;
    set((s) => {
      const next = { ...s.levelByTab };
      delete next[tabId];
      return { levelByTab: next };
    });
  },
}));

/** The tabs that are warm now. */
export function warmTabIds(levelByTab: Record<string, number>): string[] {
  return Object.keys(levelByTab).filter((id) => levelByTab[id] > 0);
}
