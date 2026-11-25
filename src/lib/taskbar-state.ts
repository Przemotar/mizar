// B217 stage 3 (SPEC § 7, owner 2026-10-18, option 2: count + progress) - the window in the
// background. What the taskbar button (Windows) or the Dock tile (macOS) says when he is not looking
// at the launcher:
//  - Windows: an overlay icon with the number of warm panes (amber disc, dark digits; none at 0); the
//    button's progress bar runs indeterminate (green) while a session works and none waits, and is
//    paused (yellow, full) while at least one waits; none when nothing runs or waits.
//  - macOS: the Dock badge with the number of warm panes (macOS draws it red); the Dock progress bar
//    shows while sessions work and none waits.
// Pure, so the decision is unit-tested; `ShellChrome.tsx` (`useTaskbarAttention`) applies it.

export type TaskbarPlatform = "win" | "mac" | "other";

/** The `ProgressBarStatus` values of `@tauri-apps/api/window`, as plain strings (the enum's values),
 *  so this module does not import the Tauri API. */
export type TaskbarProgressStatus = "none" | "indeterminate" | "paused";

export interface TaskbarProgress {
  status: TaskbarProgressStatus;
  /** 0-100, or undefined to leave the value alone. Windows: a value given in the indeterminate state
   *  switches the bar to normal, so indeterminate carries none. macOS: the Dock bar is drawn filled to
   *  this value whatever the state, so "working" there is a full bar. */
  progress?: number;
}

export interface TaskbarState {
  /** Windows overlay number; 0 = no overlay. Always 0 on the other platforms. */
  overlay: number;
  /** macOS Dock badge number; 0 = no badge. Always 0 on the other platforms. */
  badge: number;
  progress: TaskbarProgress;
}

/** The overlay's text: the count, `9+` above nine (the 16 px overlay has room for two glyphs). */
export function overlayLabel(count: number): string {
  return count > 9 ? "9+" : String(count);
}

function clampCount(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** (warm panes, working panes, platform) -> what the taskbar button / Dock tile shows. */
export function taskbarState(warm: number, working: number, platform: TaskbarPlatform): TaskbarState {
  const w = clampCount(warm);
  const busy = clampCount(working);
  if (platform === "win") {
    const progress: TaskbarProgress =
      w > 0 ? { status: "paused", progress: 100 } : busy > 0 ? { status: "indeterminate" } : { status: "none" };
    return { overlay: w, badge: 0, progress };
  }
  if (platform === "mac") {
    const progress: TaskbarProgress =
      w === 0 && busy > 0 ? { status: "indeterminate", progress: 100 } : { status: "none" };
    return { overlay: 0, badge: w, progress };
  }
  // Linux: the progress bar needs libunity and is not a platform this app ships on; say nothing.
  return { overlay: 0, badge: 0, progress: { status: "none" } };
}

/** A stable key of a state, so the hook calls the window API only when something changed. */
export function taskbarKey(s: TaskbarState): string {
  return `${s.overlay}|${s.badge}|${s.progress.status}|${s.progress.progress ?? ""}`;
}
