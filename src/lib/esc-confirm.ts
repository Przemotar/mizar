// B391 (report 2026-10-27-1042, owner: "sometimes I press Esc by accident and interrupt the turn - can
// we add a popup that confirms it?"; the maintainer's pick 2026-11-01: variant 1 "Ask first",
// docs/redesign/b391/SPEC.md). Esc while a turn runs opens a small card over the prompt box; Enter or
// a second Esc stops the turn, any other key, a click elsewhere or "Keep working" closes it. The card
// is per pane: one open at a time. A setting turns it off (Esc then stops at once, as before).

import { create } from "zustand";

/** Settings > Interface: "Confirm before Esc stops a turn". Absent = on. */
export const ESC_CONFIRM_FLAG = "cl-esc-confirm-v1";

export function escConfirmOn(): boolean {
  try {
    return window.localStorage.getItem(ESC_CONFIRM_FLAG) !== "false";
  } catch {
    return true;
  }
}

/** The card's Stop: the pane's own listener sends the interrupt (the same path as an unguarded Esc). */
export const ESC_CONFIRM_STOP_EVENT = "lc-esc-confirm-stop";

interface EscConfirmState {
  /** The tab whose card is open, or null. */
  openTab: string | null;
  open: (tabId: string) => void;
  close: (tabId?: string) => void;
}

export const useEscConfirmStore = create<EscConfirmState>((set, get) => ({
  openTab: null,
  open: (tabId) => set({ openTab: tabId }),
  // with a tab: close only that tab's card (a turn ending in another pane leaves this one alone)
  close: (tabId) => {
    if (tabId && get().openTab !== tabId) return;
    if (get().openTab !== null) set({ openTab: null });
  },
}));

/** Stop the turn from the card (its button or Enter). */
export function confirmEscStop(tabId: string): void {
  useEscConfirmStore.getState().close(tabId);
  window.dispatchEvent(new CustomEvent(ESC_CONFIRM_STOP_EVENT, { detail: { tabId } }));
}

/**
 * B399 (owner 2026-11-01: "when a message I sent still waits and I press Esc, it should cancel that
 * message and put it back into the input box, not interrupt the session"). Each pane registers how to
 * take its newest waiting message back (the launcher's queue or Claude Code's own queue); the Esc
 * listener asks it first and interrupts (or asks, B391) only when nothing was waiting.
 */
const takeBacks = new Map<string, () => boolean>();

export function registerTakeBack(tabId: string, fn: () => boolean): () => void {
  takeBacks.set(tabId, fn);
  return () => {
    if (takeBacks.get(tabId) === fn) takeBacks.delete(tabId);
  };
}

/** True when a waiting message of this pane went back into its box (the Esc is then spent). */
export function takeBackWaiting(tabId: string): boolean {
  return takeBacks.get(tabId)?.() ?? false;
}

/** What an Esc that reached the pane's interrupt does: "ask" opens the card, "stop" interrupts. */
export function escDecision(tabId: string, confirmOn: boolean = escConfirmOn()): "ask" | "stop" {
  if (!confirmOn) return "stop";
  const st = useEscConfirmStore.getState();
  if (st.openTab === tabId) {
    st.close(tabId);
    return "stop";
  }
  st.open(tabId);
  return "ask";
}
