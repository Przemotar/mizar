// s839 observation 14 — whether the debug perf HUD is on screen. Persisted, because the operator
// opens it to watch a slow session over minutes, not for one glance, and a relaunch in the middle
// of that would otherwise lose it.

import { create } from "zustand";

const STORAGE_KEY = "claude-launcher:perf-hud";

function loadOpen(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false; // private mode / quota — the HUD is a debug surface, default off
  }
}

interface PerfHudState {
  open: boolean;
  toggle: () => void;
  setOpen: (open: boolean) => void;
}

export const usePerfHudStore = create<PerfHudState>((set, get) => ({
  open: loadOpen(),
  toggle: () => get().setOpen(!get().open),
  setOpen: (open: boolean) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, open ? "1" : "0");
    } catch {
      // ignore
    }
    set({ open });
  },
}));
