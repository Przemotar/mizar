// B264 (owner 2026-10-21): stored values of removed settings are ignored by the code that is left;
// this deletes them once at start-up, so a profile does not carry them for ever.
//
// Add a key here when the feature that wrote it goes. Removing a key that is not there is a no-op.

export const REMOVED_PREF_KEYS: readonly string[] = [
  // The Normal / Debug usage mode and its per-mode feature sets (T1759 / T1899), the "current"
  // actions shape kept "for one release" (s845) and the one-time migration record.
  "claude-launcher:pane-mode",
  "claude-launcher:mode-features",
  "claude-launcher:actions-shape",
  "claude-launcher:mode-migration",
  // Settings > Interface > "Diagnostic tools" (B112).
  "cl-diagnostics-v1",
  // Settings > Messages > "Usage details inline" and "Show hooks and reminders in Normal" (T1876).
  "claude-launcher:usage-inline-debug",
  "claude-launcher:hooks-in-normal",
  // The view-mode launch default, the 1M context switch, the keystroke log, the UI chirps and the
  // row density (B264 group B).
  "lc-default-view-mode",
  "cl-context-1m-v1",
  "cl-debug-keystroke-log-v1",
  "cl-sound-enabled-v1",
  "claude-launcher:row-density",
  // The welcome dialog's "seen" flag (B264 O9 removed the dialog and the palette's "Show tutorial").
  "cl-onboarding-dismissed-v1",
  // D0078 (2.12): the usage request that used Claude Code's sign-in token is gone, and its switch
  "cl-usage-api-v1",
  // B264 O20: keys written by features removed earlier and never read again (each checked against
  // the code and its history). The Display panel and its message / action scales, borders and widths
  // (B168), the render-mode switch (T592), the Classic / New conversation style (T1838, Classic went
  // 2026-10-05), the top-bar quota gauge and the sidebar's projects cap (B155), the global spawn
  // defaults (T1877: dropped once by migrateGlobalSpawnDefaults, which runs first and stays; an older
  // build wrote two of them again) and the billing banner's dismissal.
  "claude-launcher:action-scale",
  "claude-launcher:msg-scale",
  "claude-launcher:pane-borders",
  "claude-launcher:content-max-width",
  "claude-launcher:prose-measure",
  "claude-launcher:collapse-intermediate",
  "claude-launcher:final-answer-style",
  "claude-launcher:expand-diffs",
  "claude-launcher:show-injected",
  "claude-launcher:render-mode",
  "claude-launcher:conversation-style",
  "claude-launcher:top-bar-quota",
  "lc-sidebar-projects-cap",
  "lc-default-permission",
  "lc-default-model",
  "lc-default-effort",
  "cl.banner.billing.dismissed",
  // Not listed: `inspector.drawer-minimized`, `drawer-minimize-state` and `localInspectorVersion`
  // were never written by this code base (no trace in its history); they belong to the WebView's
  // developer tools, which write them again, so deleting them would be a sweep that never finishes.
];

export function dropRemovedPrefs(storage: Pick<Storage, "removeItem"> | null = safeLocalStorage()): void {
  if (!storage) return;
  for (const key of REMOVED_PREF_KEYS) {
    try {
      storage.removeItem(key);
    } catch {
      // best-effort: a profile that cannot be written keeps the dead key, which nothing reads
    }
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}
