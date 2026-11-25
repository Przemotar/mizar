// The app's two looks: dark-stone (default) and light-stone, applied as the `data-theme-variant`
// attribute on <html> plus the `.dark` class. B190 (owner 2026-10-14, DESIGN 3b "one version"): the
// named variants (Solarized Dark, Nord, Dracula, Gruvbox Dark, Claude Code) are gone. A stored id
// from an older version is mapped to dark or light by `migrateStoredVariant` and written back once.

export type ThemeVariant = "dark-stone" | "light-stone";

const STORAGE_KEY = "cl-theme-variant-v1";

export const THEME_VARIANTS: ReadonlyArray<{ id: ThemeVariant; label: string; isDark: boolean }> = [
  { id: "dark-stone", label: "Dark", isDark: true },
  { id: "light-stone", label: "Light", isDark: false },
];

/** B190: the variants removed in 0.1.x and the look each falls back to. All were dark. */
const REMOVED_VARIANTS: Readonly<Record<string, ThemeVariant>> = {
  "solarized-dark": "dark-stone",
  nord: "dark-stone",
  dracula: "dark-stone",
  "gruvbox-dark": "dark-stone",
  "claude-code": "dark-stone",
};

const isVariant = (v: unknown): v is ThemeVariant => THEME_VARIANTS.some((m) => m.id === v);

/**
 * B190: a variant id stored by an older version becomes dark-stone or light-stone, written back so
 * it is mapped once. Anything else unknown is left to the default. Never throws.
 */
export function migrateStoredVariant(): void {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === null || isVariant(stored)) return;
    const mapped = REMOVED_VARIANTS[stored];
    if (mapped) {
      window.localStorage.setItem(STORAGE_KEY, mapped);
      window.localStorage.setItem("theme", mapped === "dark-stone" ? "dark" : "light");
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    /* no storage: the default applies */
  }
}

/** Read the current variant from localStorage. Defaults to dark-stone when absent. */
export function getCurrentVariant(): ThemeVariant {
  if (typeof window === "undefined") return "dark-stone";
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (isVariant(stored)) return stored;
    if (stored && REMOVED_VARIANTS[stored]) return REMOVED_VARIANTS[stored];
  } catch {
    /* silent */
  }
  return "dark-stone";
}

/**
 * Apply a variant: the `data-theme-variant` attribute and the `.dark` class. `persist = false`
 * applies it in this window only (a change followed from another window), so nothing echoes.
 */
export function applyVariant(variant: ThemeVariant, persist = true): void {
  if (typeof window === "undefined") return;
  const root = document.documentElement;
  root.setAttribute("data-theme-variant", variant);
  const meta = THEME_VARIANTS.find((v) => v.id === variant);
  if (meta) {
    if (meta.isDark) root.classList.add("dark");
    else root.classList.remove("dark");
  }
  if (persist) {
    try {
      window.localStorage.setItem(STORAGE_KEY, variant);
      if (meta) window.localStorage.setItem("theme", meta.isDark ? "dark" : "light");
    } catch {
      /* silent */
    }
  }
  // Dispatch an event -- components can react (e.g. an xterm theme refresh).
  window.dispatchEvent(new CustomEvent("lc-theme-variant-changed", { detail: { variant } }));
  // Audit M12 (s850): tell the OTHER windows (detached subagent / session windows).
  if (persist) {
    void import("@tauri-apps/api/event")
      .then(({ emit }) => emit(THEME_BROADCAST, variant))
      .catch(() => {});
  }
}

const THEME_BROADCAST = "lc-theme-variant-broadcast";

/**
 * Audit M12 (s850): an already-open detached window stayed dark after the main window switched to
 * light - each window applied the stored variant once, at boot. Every window now follows a change
 * made in another one: the Tauri broadcast above, and the `storage` event as the web-standard
 * path (same-origin windows sharing localStorage). Applied without persisting, so nothing echoes.
 * Returns the cleanup.
 */
export function followThemeAcrossWindows(): () => void {
  if (typeof window === "undefined") return () => {};
  const apply = (v: unknown) => {
    if (isVariant(v) && document.documentElement.getAttribute("data-theme-variant") !== v) applyVariant(v, false);
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) apply(e.newValue);
  };
  window.addEventListener("storage", onStorage);
  let unlisten: (() => void) | null = null;
  let disposed = false;
  void import("@tauri-apps/api/event")
    .then(({ listen }) => listen<string>(THEME_BROADCAST, (e) => apply(e.payload)))
    .then((u) => {
      if (disposed) u();
      else unlisten = u;
    })
    .catch(() => {});
  return () => {
    disposed = true;
    window.removeEventListener("storage", onStorage);
    unlisten?.();
  };
}

/** Init on boot -- map an old stored variant, then apply the remembered one. */
export function initThemeVariant(): void {
  migrateStoredVariant();
  applyVariant(getCurrentVariant());
}
