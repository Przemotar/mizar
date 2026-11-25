// T1770 F16 (owner s846 12:04) — WHICH subagent a pane is currently reading, per session.
//
// The viewer overlay itself is T1736's (`SubagentViewer.tsx`): it reads the subagent's transcript
// from disk, renders it with the launcher's own renderer and writes NOTHING to the PTY. What was
// missing is that the state lived inside `SubagentStrip`, so the COMPOSER - a sibling three levels
// up in `PaneShell` - could not know the pane was showing someone else's conversation. A typed
// message would have gone to the main session while the screen showed a subagent's transcript.
//
// One store, keyed by the PARENT session id: the strip writes it, the pane reads it. While it is
// set the composer labels what is sent for this subagent (T1844: the main session relays it).

import { create } from "zustand";
import type { SubagentTarget } from "@/components/claude/SubagentViewer";

interface SubagentViewState {
  /** parent session id -> the subagent being read, or absent when the pane shows the session. */
  viewing: Record<string, SubagentTarget>;
  enter: (sessionId: string, target: SubagentTarget) => void;
  leave: (sessionId: string) => void;
  /** T1888 (s852): the viewer's own Context panel, per agent id. */
  contextOpen: Record<string, boolean>;
  toggleContext: (agentId: string) => void;
}

export const useSubagentViewStore = create<SubagentViewState>((set) => ({
  contextOpen: {},
  toggleContext: (agentId) => set((s) => ({ contextOpen: { ...s.contextOpen, [agentId]: !s.contextOpen[agentId] } })),
  viewing: {},
  enter: (sessionId, target) =>
    set((s) => ({ viewing: { ...s.viewing, [sessionId]: target } })),
  leave: (sessionId) =>
    set((s) => {
      const next = { ...s.viewing };
      delete next[sessionId];
      return { viewing: next };
    }),
}));

/** The one question a component asks: is THIS pane reading a subagent right now? */
export function subagentViewTarget(
  state: SubagentViewState,
  sessionId: string | null | undefined,
): SubagentTarget | null {
  if (!sessionId) return null;
  return state.viewing[sessionId] ?? null;
}

/** Test seam. */
export function __resetSubagentViewStoreForTests(): void {
  useSubagentViewStore.setState({ viewing: {} });
}
