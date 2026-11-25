// B224: the pane drag's live state, in a store of its own. It changes while the pointer moves, so it
// stays out of the tabs store: a tabs-store write re-renders the grid and every pane and writes the
// session snapshot to localStorage. Only `DropAffordance` (the ghost / the swap overlay) reads it.
import { create } from "zustand";
import type { DropTarget } from "@/lib/pane-drop";

interface PaneDragState {
  /** The tab being dragged as a card (null with no drag). */
  draggingTabId: string | null;
  /** What a drop at the pointer would do now. */
  target: DropTarget;
  setDragging: (tabId: string | null) => void;
  setTarget: (target: DropTarget) => void;
}

export const usePaneDragStore = create<PaneDragState>((set) => ({
  draggingTabId: null,
  target: null,
  setDragging: (tabId) => set({ draggingTabId: tabId }),
  setTarget: (target) => set({ target }),
}));
