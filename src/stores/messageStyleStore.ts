// The message stream's remembered choices, persisted to localStorage. B168 (owner 2026-10-13): the
// Display panel and its variants (intermediate messages, text size, pane borders, file diffs,
// injected context, spinner tips, reading width, density by age, fold older turns, readability
// variants) are gone - the app draws one version, the one he had set.

import { create } from "zustand";

/** T1769 point 3 (owner, s845): the subagents panel folds to ONE line, and the fold is remembered. */
const STORAGE_SUBAGENTS_COLLAPSED = "claude-launcher:subagents-collapsed";
/** T1876 follow-up (mock v8 "Diff: unified / side by side"): how a diff is drawn. */
const STORAGE_DIFF_LAYOUT = "claude-launcher:diff-layout";
export type DiffLayout = "unified" | "split";
const VALID_DIFF_LAYOUT: readonly DiffLayout[] = ["unified", "split"];

function load<T extends string>(key: string, valid: readonly T[], fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw && (valid as readonly string[]).includes(raw)) return raw as T;
  } catch {
    // storage unavailable (private mode): the default
  }
  return fallback;
}

function loadBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch {
    // storage unavailable: the default
  }
  return fallback;
}

function persist(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // storage unavailable: the choice lasts for this run only
  }
}

interface MessageStyleState {
  subagentsCollapsed: boolean;
  diffLayout: DiffLayout;
  setDiffLayout: (l: DiffLayout) => void;
  toggleSubagentsCollapsed: () => void;
}

export const useMessageStyleStore = create<MessageStyleState>((set) => ({
  // Default EXPANDED: the panel is how a run is watched. The fold is his to keep.
  subagentsCollapsed: loadBool(STORAGE_SUBAGENTS_COLLAPSED, false),
  diffLayout: load<DiffLayout>(STORAGE_DIFF_LAYOUT, VALID_DIFF_LAYOUT, "unified"),
  setDiffLayout: (l) => {
    persist(STORAGE_DIFF_LAYOUT, l);
    set({ diffLayout: l });
  },
  toggleSubagentsCollapsed: () =>
    set((st) => {
      const next = !st.subagentsCollapsed;
      persist(STORAGE_SUBAGENTS_COLLAPSED, next ? "1" : "0");
      return { subagentsCollapsed: next };
    }),
}));
