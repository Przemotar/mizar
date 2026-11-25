// T1829 (owner s849) — the subagent panel's fold, remembered PER PANE (keyed by the pane's session
// id, which the recovery Restore carries back, so a relaunch opens each pane the way he left it).
//
// A session with no entry follows the app-wide default (`messageStyleStore.subagentsCollapsed`,
// T1769), so the fold he set before this change still applies until he touches a pane.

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
  /** T1873: the panel closed with its ×, per pane - the agent ids it listed at that moment. A
   *  subagent not in this list (a new dispatch) brings the panel back. In memory only. */
  hiddenBySession: Record<string, string[]>;
  hide: (sessionId: string, agentIds: string[]) => void;
  /** B525 (owner 2026-11-18, the maintainer's pick S1): the task list's drawer, per pane (in memory). One drawer
   *  at a time under the row: an open task list folds the subagents panel (without storing that as
   *  his fold) and opening the subagents closes the task list. */
  tasksOpenBySession: Record<string, boolean>;
  setTasksOpen: (key: string, open: boolean) => void;
}

export const useSubagentPanelStore = create<SubagentPanelState>((set) => ({
  tasksOpenBySession: {},
  setTasksOpen: (key, open) => set((st) => ({ tasksOpenBySession: { ...st.tasksOpenBySession, [key]: open } })),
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
