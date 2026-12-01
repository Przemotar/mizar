// B682 + B683 (his reports 2026-11-27 23:42 and 2026-11-28 00:35): three clocks of "the last
// message" disagreed. The status line counted from a reply's arrival or from the resume's seed (a
// seed written once per tab, hours old after a re-attach: "CACHE MISS 8H" while the session had
// answered 25 min before); the sidebar's warm / cold and the composer's "Cold for 1h 11m" counted
// from the last TURN END (an 80-minute turn's model calls, each of which refreshes the prompt
// cache, T630, were not seen). This store is the one answer to "when did this pane's session last
// reach the model": the latest of a live reply or turn result, a send, the resume's seed and the
// transcript's own newest request (read on mount and when the session's files change), and (I0043)
// every turn end the pane's machine writes. Every reader takes it from here, as it is.

import { create } from "zustand";
import { useTabsStore } from "@/stores/tabsStore";

interface LastRequestState {
  /** `tabId:sessionId` -> epoch ms of the newest request seen */
  byKey: Record<string, number>;
  /** a request at `ms`: kept when it is newer than the one known */
  note: (tabId: string, sessionId: string | null | undefined, ms: number | null | undefined) => void;
}

const keyOf = (tabId: string, sessionId: string) => `${tabId}:${sessionId}`;

export const useLastRequestStore = create<LastRequestState>((set, get) => ({
  byKey: {},
  note: (tabId, sessionId, ms) => {
    if (!sessionId || typeof ms !== "number" || !(ms > 0)) return;
    const k = keyOf(tabId, sessionId);
    if ((get().byKey[k] ?? 0) >= ms) return;
    set({ byKey: { ...get().byKey, [k]: ms } });
  },
}));
/** I0043: a turn's end (the pane machine's lastEndTurnTs) is a request of the pane's current session. */
export const noteTurnEnd = (tabId: string, ms: number) => useLastRequestStore.getState().note(tabId, useTabsStore.getState().tabs.find((t) => t.tabId === tabId)?.session?.session_id, ms);

/** The newest request of the session in pane `tabId`, or null when none is known. */
export function lastRequestAt(byKey: Record<string, number>, tabId: string, sessionId: string | null | undefined): number | null {
  return sessionId ? (byKey[keyOf(tabId, sessionId)] ?? null) : null;
}
