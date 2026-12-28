// L12 point 5 — what the COMPOSER has to know about the conversation above it.
//
// (Point 6's unanswered-question pins were REMOVED at T1769 point 4, owner s845 15:59.)
//
// The fact is derived in `StreamView` (which owns the messages and the live question card) and
// consumed in `PaneInput` (which owns the input box). They are per-TAB, tiny, and written on the
// same cadence the pane already re-renders on, so a store is the whole mechanism: no prop drilling
// through `PaneShell`, and no second derivation that could disagree with the first.
//
//   * `auqSlotByTab` — the DOM node where the question card renders. Point 5 (his 19:10 ask): "the
//     question card must replace the input box and block sending until answered (Claude Code's TUI
//     does this)". The card keeps its handlers in `StreamView` and is PORTALED into this node, so
//     there is exactly one card, in the place the input box used to be.

import { create } from "zustand";

interface ComposerState {
  /** tabId -> the composer's card slot, or null when the pane has no open question. */
  auqSlotByTab: Record<string, HTMLElement | null>;
  setAuqSlot: (tabId: string, el: HTMLElement | null) => void;
  /** C2: tabId -> the place under the queued and held messages where the parked ones are drawn. */
  waitSlotByTab: Record<string, HTMLElement | null>;
  setWaitSlot: (tabId: string, el: HTMLElement | null) => void;
  /** tabId -> how many messages are parked: the bottom panel counts them. */
  parkedByTab: Record<string, number>;
  setParkedCount: (tabId: string, n: number) => void;
  /** B147: tabId -> Claude Code's own input line holds text (the amber "Unsent text" row is up).
   *  A send now would be typed after it and go in as ONE glued message (measured 2026-10-13). */
  ccInputHeldByTab: Record<string, boolean>;
  setCcInputHeld: (tabId: string, held: boolean) => void;
  forgetTab: (tabId: string) => void;
}

export const useComposerStore = create<ComposerState>((set) => ({
  auqSlotByTab: {},
  waitSlotByTab: {},
  parkedByTab: {},
  setParkedCount: (tabId, n) => set((s) => ((s.parkedByTab[tabId] ?? 0) === n ? s : { parkedByTab: { ...s.parkedByTab, [tabId]: n } })),
  ccInputHeldByTab: {},
  setCcInputHeld: (tabId, held) =>
    set((state) => ((state.ccInputHeldByTab[tabId] ?? false) === held ? state : { ccInputHeldByTab: { ...state.ccInputHeldByTab, [tabId]: held } })),
  setAuqSlot: (tabId, el) =>
    set((state) => {
      if ((state.auqSlotByTab[tabId] ?? null) === el) return state; // no-op, no re-render
      return { auqSlotByTab: { ...state.auqSlotByTab, [tabId]: el } };
    }),
  setWaitSlot: (tabId, el) =>
    set((state) => ((state.waitSlotByTab[tabId] ?? null) === el ? state : { waitSlotByTab: { ...state.waitSlotByTab, [tabId]: el } })),
  forgetTab: (tabId) =>
    set((state) => {
      const slots = { ...state.auqSlotByTab };
      delete slots[tabId];
      const held = { ...state.ccInputHeldByTab };
      delete held[tabId];
      const { [tabId]: _slot, ...waitSlotByTab } = state.waitSlotByTab;
      const { [tabId]: _parked, ...parkedByTab } = state.parkedByTab;
      return { auqSlotByTab: slots, ccInputHeldByTab: held, waitSlotByTab, parkedByTab };
    }),
}));

/** Test seam: forget every pane between cases. */
export function __resetComposerStore(): void {
  useComposerStore.setState({ auqSlotByTab: {}, ccInputHeldByTab: {}, waitSlotByTab: {}, parkedByTab: {} });
}
