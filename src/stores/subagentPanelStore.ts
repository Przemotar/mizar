// The bottom panel of each pane (dock/Dock.tsx): folded or open as the user left it, by the pane's session, so a restart
// opens each as it was; and what it listed when it was closed with its X. Without a choice it follows what runs.

import { create } from "zustand";

const STORAGE_KEY = "claude-launcher:subagents-collapsed-by-session";
/** Oldest entries are dropped past this many sessions — a per-session map must not grow forever. */
const MAX_ENTRIES = 200;

function load(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === "boolean"),
    ) as Record<string, boolean>;
  } catch {
    return {};
  }
}

interface SubagentPanelState {
  collapsedBySession: Record<string, boolean>;
  setCollapsed: (sessionId: string, collapsed: boolean) => void;
  /** Closed with its X, the ids it listed at that moment: something not among them brings it back. In memory only. */
  hiddenBySession: Record<string, string[]>;
  hide: (sessionId: string, agentIds: string[]) => void;
}

export const useSubagentPanelStore = create<SubagentPanelState>((set) => ({
  hiddenBySession: {},
  hide: (sessionId, agentIds) =>
    set((st) => ({ hiddenBySession: { ...st.hiddenBySession, [sessionId]: agentIds } })),
  collapsedBySession: load(),
  setCollapsed: (sessionId, collapsed) =>
    set((st) => {
      // Re-inserted last, so the eviction below drops the least recently touched sessions.
      const entries = Object.entries(st.collapsedBySession).filter(([k]) => k !== sessionId);
      const kept = entries.slice(Math.max(0, entries.length - (MAX_ENTRIES - 1)));
      const next = { ...Object.fromEntries(kept), [sessionId]: collapsed };
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // quota / private mode: the fold still works for this run
      }
      return { collapsedBySession: next };
    }),
}));
