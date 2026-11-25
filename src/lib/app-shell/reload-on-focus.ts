// B216 (a sibling agent that keeps the project registry, 2026-10-16; owner 2026-10-18: build it):
// another program edits `agents-config.yaml` while the launcher runs, and the left panel went on
// showing the old list until a restart, Ctrl+Shift+R or the palette's "Reload the project list".
// The list is re-read when the window gets focus back - the moment he looks at it again - at most
// once per RELOAD_MIN_GAP_MS. The launcher's own writes already re-read it (add / remove / edit).

export const RELOAD_MIN_GAP_MS = 5000;

/** Re-read now? Only on the change from unfocused to focused, and not twice within the gap. */
export function shouldReloadOnFocus(wasFocused: boolean, focused: boolean, lastReloadAt: number, now: number): boolean {
  return !wasFocused && focused && now - lastReloadAt >= RELOAD_MIN_GAP_MS;
}
