// B517 (the maintainer's pick 2026-11-17: variant 1 + the sidebar's "signed out" mark) - which panes' sessions
// had a request refused because the Claude login ended (`isLoginExpiredRecord`). Set by the stream
// view's assistant records; cleared by a later reply that is not that error, or Claude Code's
// "Login successful". Readers: the pane's sign-in card (TuiCards) and the sidebar row.
// Per-tab-cache leak class (as `activityLineStore`): `forgetLogin` runs where tabsStore drops a tab.

import { create } from "zustand";

export interface SignedOut {
  /** Claude Code's own words ("Login reached its time limit · Please run /login"). */
  text: string;
  /** ms epoch of the first refused request since the last good one. */
  at: number;
}

interface LoginState {
  signedOutByTab: Record<string, SignedOut>;
  markSignedOut: (tabId: string, text: string, at: number) => void;
  clearSignedOut: (tabId: string) => void;
}

export const useLoginStore = create<LoginState>((set) => ({
  signedOutByTab: {},
  markSignedOut: (tabId, text, at) =>
    set((s) => (s.signedOutByTab[tabId] ? s : { signedOutByTab: { ...s.signedOutByTab, [tabId]: { text, at } } })),
  clearSignedOut: (tabId) =>
    set((s) => {
      if (!s.signedOutByTab[tabId]) return s;
      const next = { ...s.signedOutByTab };
      delete next[tabId];
      return { signedOutByTab: next };
    }),
}));

export function forgetLogin(tabId: string): void {
  useLoginStore.getState().clearSignedOut(tabId);
}
