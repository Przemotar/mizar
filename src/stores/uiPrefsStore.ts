// B112 (owner 2026-10-09: "the first 5 minutes - do all you described"; "do as you recommend"):
// how the launcher meets someone new. The sidebar's launch options: one "Launch options" line that
// opens to the chips (the maintainer's pick "Folded"), remembered.
//
// B264 (owner 2026-10-21): the "Diagnostic tools" switch went with the Normal / Debug usage mode it
// placed; its stored key is dropped at start-up (`lib/removed-prefs.ts`).
//
// B143 (owner 2026-10-13): of the three update prompts he picked "Background" (the release downloads
// and verifies by itself, then one "Restart to update" chip); the switch and the other two are gone.

import { create } from "zustand";

const K_LAUNCH_OPEN = "cl-launch-options-open-v1";
const K_PANE_CLOSE = "cl-pane-close-v1";
const K_RECAP_AWAY = "cl-recap-away-min-v1";
const K_RESTORE_ON_START = "cl-restore-on-start-v1";

/** B546 (owner 2026-11-19, "customizable in settings", default 15): minutes away from a pane before
 *  Claude Code hears "blurred" and may write its recap; 0 = at once, -1 = never. */
export const RECAP_AWAY_CHOICES = [0, 5, 15, 30, -1] as const;
const asRecapAway = (v: string | null): number => {
  const n = Number(v);
  return v !== null && (RECAP_AWAY_CHOICES as readonly number[]).includes(n) ? n : 15;
};

/** B518 (the maintainer's pick 2026-11-17): what a pane's close does with a session that can keep running. */
export type PaneCloseChoice = "ask" | "keep" | "end";
const asPaneClose = (v: string | null): PaneCloseChoice => (v === "ask" || v === "end" ? v : "keep");

const read = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode - this window still follows it */
  }
};

interface UiPrefsState {
  /** B112 (the maintainer's pick "Folded"): the sidebar's launch options are open (the chips) or folded - remembered. */
  launchOptionsOpen: boolean;
  setLaunchOptionsOpen: (open: boolean) => void;
  /** B932: keep running, no question (the default), ask, or end the session. */
  paneClose: PaneCloseChoice;
  setPaneClose: (choice: PaneCloseChoice) => void;
  /** B546: minutes away before "blurred" (0 at once, -1 never). */
  recapAwayMin: number;
  setRecapAwayMin: (min: number) => void;
  /** B741 (report 2026-11-27-1335): on start, reopen the last run's panes without asking (default on). */
  restoreOnStart: boolean;
  setRestoreOnStart: (on: boolean) => void;
}

export const useUiPrefsStore = create<UiPrefsState>((set) => ({
  launchOptionsOpen: read(K_LAUNCH_OPEN) === "true",
  setLaunchOptionsOpen: (launchOptionsOpen) => {
    write(K_LAUNCH_OPEN, launchOptionsOpen ? "true" : "false");
    set({ launchOptionsOpen });
  },
  paneClose: asPaneClose(read(K_PANE_CLOSE)),
  setPaneClose: (paneClose) => {
    write(K_PANE_CLOSE, paneClose);
    set({ paneClose });
  },
  recapAwayMin: asRecapAway(read(K_RECAP_AWAY)),
  setRecapAwayMin: (min) => {
    const recapAwayMin = asRecapAway(String(min));
    write(K_RECAP_AWAY, String(recapAwayMin));
    set({ recapAwayMin });
  },
  restoreOnStart: read(K_RESTORE_ON_START) !== "false",
  setRestoreOnStart: (restoreOnStart) => {
    write(K_RESTORE_ON_START, restoreOnStart ? "true" : "false");
    set({ restoreOnStart });
  },
}));
