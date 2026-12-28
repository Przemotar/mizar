// T1838 (owner s849 15:00-15:11) - the "Conversation style: Classic / New" switch and the settings
// the New style reads.
//
// Owner 2026-09-29: New is the one style; the switch is gone (Classic was picked by mistake in
// v0.1.17 and reverted the same day), and Classic's rendering code went on 2026-10-05. New is the compact, frameless stream from the final mock
// (`results/taste-variants/launcher-s849-conversation/v8.html`, minus the editor links) plus the
// Context side panel. Per APP, like every other display preference here.

import { create } from "zustand";

/** T1838 SPEC v2 (s853): the Context panel's tabs - the turn list (default) and the session-wide ranking. */
export type ContextTab = "turns" | "heavy" | "requests";

/** B935 (D0101, his pick 2026-12-28): how the conversation's action groups sit. "now", the default:
 *  while Claude works a group is one line, the step it is at (a failed step stays under it), and it
 *  reads as its summary once Claude goes on. B415 (owner's pick 2026-11-01): "done": the groups of
 *  the turn that runs stay open (he watches it work) and fold to their summary line when the turn
 *  ends, as Claude Code's own ctrl+o and the Claude app do; "open": every group stays open (the look
 *  before B415, T1759's "Action cards expanded by default"). */
export type ActionGroupsMode = "now" | "done" | "open";

// B264: the row density choice is gone (Compact is the one look); main.tsx clears a stored value.
const K_TAB = "claude-launcher:context-tab";
const K_HEAVY_GROUPED = "claude-launcher:context-heavy-grouped";
export const K_ACTION_GROUPS = "claude-launcher:action-groups";

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // best-effort, like every other preference in this app
  }
}

interface ConversationStyleState {
  /** The Context panel's sub-tab. */
  contextTab: ContextTab;
  /** B84: the Heaviest list sums repeats of one item (on, the default) or lists every load. */
  heavyGrouped: boolean;
  setHeavyGrouped: (on: boolean) => void;
  /** T1838 SPEC v2: the Context panel widened to the pane's full width (the after-session view), per session. */
  contextExpanded: Record<string, boolean>;
  setContextExpanded: (sessionId: string, on: boolean) => void;
  /** B369 (docs/redesign/b369/SPEC.md): the Repo panel's full-size view, per session, like `contextExpanded`. */
  repoExpanded: Record<string, boolean>;
  setRepoExpanded: (sessionId: string, on: boolean) => void;
  setContextTab: (t: ContextTab) => void;
  /** B415: Settings > Conversation, "Action groups". Default "now" (B935). */
  actionGroups: ActionGroupsMode;
  setActionGroups: (mode: ActionGroupsMode) => void;
}

function readState(): Pick<ConversationStyleState, "contextTab" | "heavyGrouped" | "actionGroups"> {
  const tab = read(K_TAB);
  const groups = read(K_ACTION_GROUPS);
  return {
    contextTab: tab === "heavy" || tab === "requests" ? tab : "turns",
    heavyGrouped: read(K_HEAVY_GROUPED) !== "0",
    actionGroups: groups === "open" || groups === "done" ? groups : "now",
  };
}

export const useConversationStyleStore = create<ConversationStyleState>((set) => ({
  ...readState(),
  contextExpanded: {},
  setContextExpanded: (sessionId, on) => set((s) => ({ contextExpanded: { ...s.contextExpanded, [sessionId]: on } })),
  repoExpanded: {},
  setRepoExpanded: (sessionId, on) => set((s) => ({ repoExpanded: { ...s.repoExpanded, [sessionId]: on } })),
  setHeavyGrouped: (on) => {
    write(K_HEAVY_GROUPED, on ? "1" : "0");
    set({ heavyGrouped: on });
  },
  setContextTab: (contextTab) => {
    write(K_TAB, contextTab);
    set({ contextTab });
  },
  setActionGroups: (actionGroups) => {
    write(K_ACTION_GROUPS, actionGroups);
    set({ actionGroups });
  },
}));

/** Test seam: forget the stored values and re-read the defaults. */
export function __resetConversationStyleStoreForTests(): void {
  for (const k of [K_TAB, K_HEAVY_GROUPED, K_ACTION_GROUPS]) {
    try {
      window.localStorage.removeItem(k);
    } catch {
      // ignore
    }
  }
  useConversationStyleStore.setState({ ...readState(), contextExpanded: {}, repoExpanded: {} });
}
