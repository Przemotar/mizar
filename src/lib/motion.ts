// T1851 (s850): the launcher's motion setting and the one question every JS animation asks first.
//
// The CSS half lives in `styles.css`: the tokens in `@theme` (`--motion-fast`, `--motion-move`,
// `--ease-out`, `--ease-standard`) and the blanket rule that zeroes every CSS animation under
// `prefers-reduced-motion` OR `html[data-motion="off"]`. That rule does not reach Web Animations
// (`element.animate`), so JS-driven motion calls `motionEnabled()` before it plays anything.
// The constants below mirror the tokens; a unit test keeps the two in step.

export const MOTION_FAST_MS = 120;
export const MOTION_MOVE_MS = 180;
export const EASE_OUT = "cubic-bezier(0.2, 0, 0, 1)";
/** B103: the polish pass's longer move (a card arriving, a reply landing, a pane flying to the dock). */
export const MOTION_GLIDE_MS = 240;

export type MotionPref = "subtle" | "off";

export const MOTION_PREFS: { id: MotionPref; label: string }[] = [
  { id: "subtle", label: "Subtle" },
  { id: "off", label: "Off" },
];

const STORAGE_KEY = "cl-motion-v1";
const BROADCAST = "lc-motion-broadcast";
const isPref = (v: unknown): v is MotionPref => v === "subtle" || v === "off";

/** The stored setting; Subtle when nothing (or garbage) is stored. */
export function getMotionPref(): MotionPref {
  try {
    const v = window.localStorage.getItem(STORAGE_KEY);
    if (isPref(v)) return v;
  } catch {
    /* storage unavailable: the default */
  }
  return "subtle";
}

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

/** True only when the OS does not ask for reduced motion AND the setting is not Off. */
export function motionEnabled(): boolean {
  if (typeof document === "undefined") return false;
  if (prefersReducedMotion()) return false;
  return document.documentElement.getAttribute("data-motion") !== "off";
}

/** Apply the setting to this window (`data-motion` on `<html>`); `persist` also stores and broadcasts it. */
export function applyMotionPref(pref: MotionPref, persist = true): void {
  document.documentElement.setAttribute("data-motion", pref);
  if (!persist) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    /* the window still follows it for this run */
  }
  void import("@tauri-apps/api/event")
    .then(({ emit }) => emit(BROADCAST, pref))
    .catch(() => {});
}

/**
 * Every window (main and detached) applies the stored setting at boot and follows a change made in
 * another one: the Tauri broadcast, plus the `storage` event for same-origin windows. Applied
 * without persisting, so nothing echoes. Returns the cleanup.
 */
export function initMotionPref(): () => void {
  if (typeof window === "undefined") return () => {};
  applyMotionPref(getMotionPref(), false);
  const apply = (v: unknown) => {
    if (isPref(v)) applyMotionPref(v, false);
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) apply(e.newValue);
  };
  window.addEventListener("storage", onStorage);
  let unlisten: (() => void) | null = null;
  let disposed = false;
  void import("@tauri-apps/api/event")
    .then(({ listen }) => listen<string>(BROADCAST, (e) => apply(e.payload)))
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
