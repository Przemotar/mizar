import { create } from "zustand";

// Local launcher preferences for projects: identity-color overrides + display
// order. Per-user UI prefs -> localStorage (same convention as the other
// launcher toggles), NOT the APPCONFIG overlay: it must work for registry
// agents (agents.toml, not patchable via update_project) and user-added
// projects alike, with zero backend surface.

const STORAGE_KEY = "lc-project-prefs-v1";

interface Persisted {
  colors: Record<string, string>;
  order: string[];
  /** Projects hidden from the sidebar (still manageable in Project settings). */
  hidden: string[];
}

const EMPTY: Persisted = { colors: {}, order: [], hidden: [] };

function load(): Persisted {
  if (typeof window === "undefined") return { ...EMPTY };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    return {
      colors: parsed.colors && typeof parsed.colors === "object" ? parsed.colors : {},
      order: Array.isArray(parsed.order) ? parsed.order.filter((x) => typeof x === "string") : [],
      hidden: Array.isArray(parsed.hidden) ? parsed.hidden.filter((x) => typeof x === "string") : [],
    };
  } catch {
    return { ...EMPTY };
  }
}

function save(state: Persisted) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* quota/privacy errors - prefs just stay session-local */
  }
}

interface ProjectPrefsState extends Persisted {
  /** Set an explicit color override; null clears it back to auto/toml. */
  setColor: (id: string, hex: string | null) => void;
  /** Persist a full display-order list (materialized by the caller). */
  setOrder: (order: string[]) => void;
  /** Hide/show a project in the sidebar (registry agents' non-destructive "remove"). */
  setHidden: (id: string, hidden: boolean) => void;
}

export const useProjectPrefsStore = create<ProjectPrefsState>((set, get) => ({
  ...load(),
  setColor: (id, hex) => {
    const colors = { ...get().colors };
    if (hex) colors[id] = hex;
    else delete colors[id];
    set({ colors });
    const { order, hidden } = get();
    save({ colors, order, hidden });
  },
  setOrder: (order) => {
    set({ order });
    const { colors, hidden } = get();
    save({ colors, order, hidden });
  },
  setHidden: (id, isHidden) => {
    const hidden = get().hidden.filter((x) => x !== id);
    if (isHidden) hidden.push(id);
    set({ hidden });
    const { colors, order } = get();
    save({ colors, order, hidden });
  },
}));
