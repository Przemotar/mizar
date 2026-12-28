// T1876 item 4 (owner s851 09:55, "while testing I want a switch in the session's top bar from the
// collapsed to the expanded details of the action blocks") - expand / collapse every action block
// of ONE pane from its header.
//
// The command is per pane (keyed by the pane's session) and overrides the mode's "Action cards
// expanded by default" for that pane only. Each press bumps `gen`: a group or row toggled by hand
// remembers the generation it was toggled in, so its own choice holds until the next press - and
// the next press opens or closes everything again, which is what "all" means.

import { create } from "zustand";

export interface PaneExpandAll {
  open: boolean;
  gen: number;
}

interface PaneExpandState {
  bySession: Record<string, PaneExpandAll>;
  setAll: (sessionId: string, open: boolean) => void;
}

export const usePaneExpandStore = create<PaneExpandState>((set) => ({
  bySession: {},
  setAll: (sessionId, open) =>
    set((s) => ({
      bySession: { ...s.bySession, [sessionId]: { open, gen: (s.bySession[sessionId]?.gen ?? 0) + 1 } },
    })),
}));

/** A block's hand toggle, stamped with the generation of the pane command it was made under. */
export interface HandToggle {
  open: boolean;
  gen: number;
}

/**
 * Whether a block is open: its hand toggle when made after the pane's last "all" command, else the
 * pane command, else the default (the mode's cardsOpen for a group, closed for a row).
 */
export function blockOpen(hand: HandToggle | null, all: PaneExpandAll | undefined, fallback: boolean): boolean {
  const gen = all?.gen ?? 0;
  if (hand && hand.gen === gen) return hand.open;
  return all ? all.open : fallback;
}

/**
 * B415 (owner's pick 2026-11-01): a group's default before any hand toggle or pane command. In the
 * "done" mode a group whose turn has finished folds to its summary line; the running turn's groups
 * stay open. "open" keeps every group open. B935: "now" folds the running turn's groups too.
 */
export function groupDefaultOpen(mode: "now" | "done" | "open", settled: boolean, hookBlocked = false, oneStep = false): boolean {
  // B585 (18), QA5 C28: a call a hook refused stays open, as Claude Code shows it (the command, "Not
  // run" and the hook's reason) - folded it read "Hook blocked a command · 1 error" and nothing more.
  // B858a review: a group of one step stays open too - folding it saves no room, it only hides the
  // step's file name and reason behind a header (a failed Read: "Read 1 file · 1 error").
  return mode === "open" || (mode === "done" && !settled) || hookBlocked || oneStep;
}

/**
 * B415: a group's hand toggle outlives its component. The list is virtualized, so a group scrolled
 * far away unmounts and mounts again later; the toggle he made (opening a finished turn's group, or
 * folding the running one) must hold when it comes back, as it holds when the turn ends. Keyed by
 * the pane's session and the group's id; it only grows by the groups he clicks.
 */
const handMemory = new Map<string, HandToggle>();
const handKey = (sessionId: string, groupId: string) => `${sessionId}\u0000${groupId}`;

export function rememberedHand(sessionId: string | undefined, groupId: string | undefined): HandToggle | null {
  if (!sessionId || !groupId) return null;
  return handMemory.get(handKey(sessionId, groupId)) ?? null;
}

export function rememberHand(sessionId: string | undefined, groupId: string | undefined, hand: HandToggle): void {
  if (!sessionId || !groupId) return;
  handMemory.set(handKey(sessionId, groupId), hand);
}

/** B415 review: a closed pane's toggles and its Expand all / Collapse all go with it (tabsStore closeTab). */
export function forgetPaneExpand(sessionId: string): void {
  const prefix = `${sessionId}\u0000`;
  for (const k of [...handMemory.keys()]) if (k.startsWith(prefix)) handMemory.delete(k);
  if (usePaneExpandStore.getState().bySession[sessionId]) {
    usePaneExpandStore.setState((s) => {
      const bySession = { ...s.bySession };
      delete bySession[sessionId];
      return { bySession };
    });
  }
}

/** Test seam. */
export function __clearHandMemoryForTests(): void {
  handMemory.clear();
}
