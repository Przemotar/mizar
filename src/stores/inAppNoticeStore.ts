// B629 (variant 2, b): the in-app notices for sessions not on screen (components/app/InAppNotices.tsx
// draws them). One per pane: a newer notice of the same pane replaces the older one; at most three.

import { create } from "zustand";

export interface InAppNotice {
  id: number;
  tabId: string;
  title: string;
  sub: string | null;
  body: string;
  /** B932: what the notice offers in place of Open (a closed pane's Undo). */
  action?: { label: string; run: () => void };
}

interface NoticeState {
  notices: InAppNotice[];
  push: (n: Omit<InAppNotice, "id">) => void;
  dismiss: (id: number) => void;
  /** The pane was opened: its notice is old news. */
  dismissTab: (tabId: string) => void;
}

let nextId = 1;

export const useInAppNoticeStore = create<NoticeState>((set) => ({
  notices: [],
  push: (n) => set((s) => ({ notices: [...s.notices.filter((x) => x.tabId !== n.tabId), { ...n, id: nextId++ }].slice(-3) })),
  dismiss: (id) => set((s) => ({ notices: s.notices.filter((x) => x.id !== id) })),
  dismissTab: (tabId) => set((s) => (s.notices.some((x) => x.tabId === tabId) ? { notices: s.notices.filter((x) => x.tabId !== tabId) } : s)),
}));
