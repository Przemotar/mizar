// B437 - the per-tab facts the activity line is made of (lib/activity-line.ts): the pane's newest
// tool row and what its question card asks. Two writers, both already parsing: the stream view's
// assistant records (`handleStreamEvent`) and the question card's lifecycle (`useTuiScreenState`).
// Readers: the sidebar's Open sessions rows and the dock chips.
//
// Cheap by construction: a write that changes nothing returns the same state (no re-render), so a
// repainted menu or a repeated record costs a comparison. Per-tab-cache leak class (as
// `ptyAgentsStore`): `forgetActivityLine` runs where tabsStore drops a tab.

import { create } from "zustand";
import { blockedByHook, sameAsk, type ActivityAsk, type ActivityTool, type TabActivity, type ToolResultFact } from "@/lib/activity-line";

interface ActivityLineState {
  byTab: Record<string, TabActivity>;
  setTool: (tabId: string, tool: ActivityTool) => void;
  /** B491: these tool_use ids have their results: the matching tool row is over (B573: a fact
   *  naming a hook's refusal of that very tool marks it blocked). */
  setToolDone: (tabId: string, results: ReadonlyArray<string | ToolResultFact>) => void;
  /** A user text record began a turn at `at` (ms epoch); an earlier time is no change. */
  setTurnStart: (tabId: string, at: number) => void;
  /** `null` clears the ask (the card went). */
  setAsk: (tabId: string, ask: ActivityAsk | null) => void;
  clearTab: (tabId: string) => void;
}

export const useActivityLineStore = create<ActivityLineState>((set) => ({
  byTab: {},
  setTool: (tabId, tool) =>
    set((s) => {
      const prev = s.byTab[tabId];
      const old = prev?.tool;
      if (old && old.id === tool.id && old.name === tool.name && old.arg === tool.arg) return s;
      return { byTab: { ...s.byTab, [tabId]: { ...prev, tool } } };
    }),
  setToolDone: (tabId, results) =>
    set((s) => {
      const prev = s.byTab[tabId];
      const tool = prev?.tool;
      if (!tool || tool.done) return s;
      const hit = results.map((r): ToolResultFact => (typeof r === "string" ? { id: r } : r)).find((r) => r.id === tool.id);
      if (!hit) return s;
      const next: ActivityTool = { ...tool, done: true };
      if (blockedByHook(tool, hit)) next.blocked = true;
      return { byTab: { ...s.byTab, [tabId]: { ...prev, tool: next } } };
    }),
  setTurnStart: (tabId, at) =>
    set((s) => {
      const prev = s.byTab[tabId];
      if ((prev?.turnFrom ?? 0) >= at) return s;
      return { byTab: { ...s.byTab, [tabId]: { ...prev, turnFrom: at } } };
    }),
  setAsk: (tabId, ask) =>
    set((s) => {
      const prev = s.byTab[tabId];
      if (sameAsk(prev?.ask, ask)) return s;
      const next: TabActivity = { ...prev };
      if (ask) next.ask = ask;
      else delete next.ask;
      return { byTab: { ...s.byTab, [tabId]: next } };
    }),
  clearTab: (tabId) =>
    set((s) => {
      if (!(tabId in s.byTab)) return s;
      const next = { ...s.byTab };
      delete next[tabId];
      return { byTab: next };
    }),
}));

/** The tab went (closed, or detached to another window): its facts go with it. */
export function forgetActivityLine(tabId: string): void {
  useActivityLineStore.getState().clearTab(tabId);
}
