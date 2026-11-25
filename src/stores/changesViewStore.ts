// B430: the Changes view's state per pane - open or not, its scope, the picked file, the header
// chip's numbers (from the parsed messages while a turn runs; the Rust answer's
// once read at a turn end or when the view opens). B479: while the pane shows a subagent's view, that
// subagent's own numbers (`subagent`), published by the viewer while it is mounted.

import { create } from "zustand";
import type { ChangesScope, SessionChanges } from "@/lib/tauri";
import { EMPTY_SUMMARY, sameSummary, type ChangesSummary } from "@/lib/session-changes";

export interface PaneChanges {
  open: boolean;
  scope: ChangesScope;
  selected: string | null;
  /** From the parsed messages (live). */
  summary: ChangesSummary;
  /** The last "This session" answer from Rust, with the summary it was read against. */
  exact: ExactNumbers | null;
  /** B479: the subagent this pane shows now (its view is open), with its own numbers; null = none. */
  subagent: SubagentChanges | null;
}

export interface ExactNumbers {
  files: number;
  added: number;
  removed: number;
  against: ChangesSummary;
}

/** B479: one subagent's changes while its view is open over the pane. */
export interface SubagentChanges {
  agentId: string;
  title: string;
  /** The subagent's own working dir (its worktree), or the pane's. */
  cwd: string | undefined;
  /** From its parsed messages; null until its transcript was read. */
  summary: ChangesSummary | null;
  exact: ExactNumbers | null;
}

const blank = (): PaneChanges => ({ open: false, scope: "session", selected: null, summary: EMPTY_SUMMARY, exact: null, subagent: null });

interface State {
  byTab: Record<string, PaneChanges>;
  setSummary: (tabId: string, s: ChangesSummary) => void;
  setExact: (tabId: string, answer: SessionChanges) => void;
  /** B479: the subagent view publishes its numbers while mounted (`summary` null = not read yet). */
  setSubagent: (tabId: string, sub: { agentId: string; title: string; cwd: string | undefined; summary: ChangesSummary | null }) => void;
  /** B479: Rust's answer for that subagent (ignored when another subagent is on screen now). */
  setSubagentExact: (tabId: string, agentId: string, answer: SessionChanges) => void;
  /** B479: the subagent view left (only when it is still the one published). */
  clearSubagent: (tabId: string, agentId: string) => void;
  /** Opens the view; `scope` switches it first (the end-of-turn link opens on "Last turn"). */
  open: (tabId: string, scope?: ChangesScope) => void;
  close: (tabId: string) => void;
  toggle: (tabId: string) => void;
  setScope: (tabId: string, scope: ChangesScope) => void;
  select: (tabId: string, path: string | null) => void;
}

export const useChangesViewStore = create<State>((set, get) => {
  const patch = (tabId: string, f: (p: PaneChanges) => Partial<PaneChanges>) =>
    set((s) => {
      const cur = s.byTab[tabId] ?? blank();
      return { byTab: { ...s.byTab, [tabId]: { ...cur, ...f(cur) } } };
    });
  return {
    byTab: {},
    setSummary: (tabId, summary) => {
      if (sameSummary(get().byTab[tabId]?.summary, summary)) return;
      patch(tabId, () => ({ summary }));
    },
    setExact: (tabId, answer) => patch(tabId, (p) => ({ exact: exactOf(answer, p.summary) })),
    setSubagent: (tabId, sub) => {
      const cur = get().byTab[tabId]?.subagent;
      if (cur && cur.agentId === sub.agentId && cur.title === sub.title && cur.cwd === sub.cwd) {
        if (cur.summary === sub.summary || (cur.summary && sub.summary && sameSummary(cur.summary, sub.summary))) return;
        patch(tabId, () => ({ subagent: { ...cur, summary: sub.summary } }));
        return;
      }
      patch(tabId, () => ({ subagent: { ...sub, exact: null } }));
    },
    setSubagentExact: (tabId, agentId, answer) =>
      patch(tabId, (p) => (p.subagent && p.subagent.agentId === agentId ? { subagent: { ...p.subagent, exact: exactOf(answer, p.subagent.summary ?? EMPTY_SUMMARY) } } : {})),
    clearSubagent: (tabId, agentId) => {
      if (get().byTab[tabId]?.subagent?.agentId !== agentId) return;
      patch(tabId, () => ({ subagent: null }));
    },
    open: (tabId, scope) => patch(tabId, (p) => ({ open: true, ...(scope && scope !== p.scope ? { scope, selected: null } : {}) })),
    close: (tabId) => patch(tabId, () => ({ open: false })),
    toggle: (tabId) => patch(tabId, (p) => ({ open: !p.open })),
    setScope: (tabId, scope) => patch(tabId, () => ({ scope, selected: null })),
    select: (tabId, selected) => patch(tabId, () => ({ selected })),
  };
});

function exactOf(answer: SessionChanges, against: ChangesSummary): ExactNumbers {
  let added = 0;
  let removed = 0;
  for (const f of answer.files) {
    added += f.added;
    removed += f.removed;
  }
  return { files: answer.files.length, added, removed, against };
}

/** The chip's numbers: Rust's while no call landed since it was read, else the live sum of the calls.
 *  B479: while a subagent's view is open, that subagent's (never the session's). */
export function chipNumbers(p: PaneChanges | undefined): { files: number; added: number; removed: number } {
  if (!p) return { files: 0, added: 0, removed: 0 };
  if (p.subagent) {
    const sub = p.subagent;
    const summary = sub.summary ?? EMPTY_SUMMARY;
    if (sub.exact && sameSummary(sub.exact.against, summary)) return sub.exact;
    return summary;
  }
  if (p.exact && sameSummary(p.exact.against, p.summary)) return p.exact;
  return p.summary;
}
