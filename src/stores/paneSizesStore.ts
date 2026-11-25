// T1638 / R3 (s829) — where the dragged pane boundaries live.
//
// Keyed BY PANE COUNT, not by tab: the grid template belongs to a layout, and the user's sense of
// "my 4-pane layout is 70/30" must survive closing a pane and opening another. A per-tab key would
// reset the layout every time a session ended, which is the opposite of what a remembered size is
// for.
//
// Persisted per viewer through localStorage, every access wrapped: a private window, cleared site
// data or a quota failure must cost the remembered size and nothing else (house rule, and the same
// shape as `session-model-memo.ts`).

import { create } from "zustand";
import { defaultSizes, sanitize, type PaneSizes } from "@/lib/pane-sizes";

export const STORAGE_KEY = "lc-pane-sizes";

type ByCount = Record<number, PaneSizes>;

function load(): ByCount {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: ByCount = {};
    for (const [k, v] of Object.entries(parsed)) {
      const count = Number(k);
      if (!Number.isInteger(count) || count < 1) continue;
      // Sanitised on the way IN, so nothing downstream has to wonder whether the numbers are sane.
      out[count] = sanitize(v, count);
    }
    return out;
  } catch {
    return {};
  }
}

function save(state: ByCount): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* storage unavailable — the layout just stops being remembered across restarts */
  }
}

interface PaneSizesState {
  byCount: ByCount;
  /** The sizes for a pane count, defaults included — never undefined. */
  get: (paneCount: number) => PaneSizes;
  set: (paneCount: number, sizes: PaneSizes) => void;
  /** Back to the shipped template for this layout. */
  reset: (paneCount: number) => void;
}

export const usePaneSizesStore = create<PaneSizesState>((set, get) => ({
  byCount: load(),
  get: (paneCount) => get().byCount[paneCount] ?? defaultSizes(paneCount),
  set: (paneCount, sizes) =>
    set((s) => {
      const next = { ...s.byCount, [paneCount]: sizes };
      save(next);
      return { byCount: next };
    }),
  reset: (paneCount) =>
    set((s) => {
      const next = { ...s.byCount };
      delete next[paneCount];
      save(next);
      return { byCount: next };
    }),
}));
