// T1889 (s852): the newest scheduled wakeup per session id. The pane header polls its own session
// (it owns the working dir) and writes here; the sidebar's project row reads the same entry, so a
// wakeup is visible without opening the pane and both places can never disagree.

import { create } from "zustand";
import type { WakeupFacts } from "@/lib/wakeup";

interface WakeupState {
  bySession: Record<string, WakeupFacts | null>;
  set: (sessionId: string, facts: WakeupFacts | null) => void;
}

export const useWakeupStore = create<WakeupState>((set) => ({
  bySession: {},
  set: (sessionId, facts) => set((s) => ({ bySession: { ...s.bySession, [sessionId]: facts } })),
}));
