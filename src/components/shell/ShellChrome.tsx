// B155 (A4, owner 2026-10-13): the window has no top bar. What it carried lives here, at its new
// homes:
//  - the sidebar toggle and search sit in the sidebar's first row, right of the macOS traffic lights
//    (x 76 in every mode); with the sidebar hidden they float at the same place over the grid;
//  - mute, diagnostics, report, display (theme inside), settings and the account moved to the
//    sidebar footer (AppBar);
//  - the "Waiting for you" chip and its Ctrl/Cmd+J are gone (the panes and the session rows say it);
//  - the window title still counts the sessions that need him (taskbar / Dock / window menu);
//  - on Windows / Linux the caption buttons sit in the window's top-right corner, over the grid's
//    top-right pane header, whose controls make room for them (`data-corner` on the pane); B194: in
//    a notch cut out of that pane, on the window's ground, so they read as the window's, not the pane's.

import { useEffect, useState, useCallback, useRef, useSyncExternalStore } from "react";
import { PanelLeft, Search, Minus, Square, Copy, X } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { SIDEBAR_SHORTCUT, formatShortcut, isMacPlatform, isWindowsPlatform } from "@/lib/platform-keys";
import { useTabsStore } from "@/stores/tabsStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { usePtyAgentsStore } from "@/stores/ptyAgentsStore";
import { usePaneWarmthStore, warmTabIds } from "@/stores/paneWarmthStore";
import { windowTitle } from "@/lib/attention";
import { workingPanes } from "@/lib/update-busy";
import { taskbarState, taskbarKey, type TaskbarPlatform } from "@/lib/taskbar-state";
import { createTaskbarApplier, type TaskbarApplier, type TaskbarWindow } from "@/lib/taskbar-apply";
import { CornerUsage } from "./CornerUsage";
import { IdleWaitChip } from "./IdleWaitChip";

/** The sidebar toggle, and the search button where the sidebar's footer (with its own search) is not on
 *  screen. B172 (owner 2026-10-13): the sidebar's first row carries the toggle only. */
function NavButtons({
  onToggleSidebar,
  onOpenPalette,
  pinned,
  onToggleHover,
  onToggleHoverEnd,
}: {
  onToggleSidebar: () => void;
  onOpenPalette?: () => void;
  pinned: boolean;
  /** B175: hovering the toggle of a HIDDEN sidebar slides it in over the panes (as in the Claude app). */
  onToggleHover?: () => void;
  onToggleHoverEnd?: () => void;
}) {
  return (
    <>
      <button
        type="button"
        className="lc-icon-btn"
        data-testid="sidebar-toggle"
        onClick={onToggleSidebar}
        onPointerEnter={onToggleHover}
        onPointerLeave={onToggleHoverEnd}
        title={pinned ? `Hide sidebar (${SIDEBAR_SHORTCUT})` : `Pin the sidebar (${SIDEBAR_SHORTCUT})`}
        aria-label={pinned ? "Hide sidebar" : "Show sidebar"}
        aria-pressed={pinned}
      >
        <PanelLeft size={16} strokeWidth={1.8} aria-hidden />
      </button>
      {onOpenPalette && <SearchButton onOpenPalette={onOpenPalette} />}
    </>
  );
}

function SearchButton({ onOpenPalette }: { onOpenPalette: () => void }) {
  return (
    <button
      type="button"
      className="lc-icon-btn"
      data-testid="sidebar-search"
      onClick={onOpenPalette}
      title={`Search sessions, files and actions (${formatShortcut("Mod+K")})`}
      aria-label="Search"
    >
      <Search size={16} strokeWidth={1.8} aria-hidden />
    </button>
  );
}

/** The sidebar's first row: the space the traffic lights sit in and the toggle. The empty parts drag
 *  the window (the top bar that did it is gone). B172: no search here - the footer has one, and ⌘K
 *  opens the palette. */
export function SidebarTopRow({ onToggleSidebar, isMac, pinned = true }: { onToggleSidebar: () => void; isMac?: boolean; pinned?: boolean }) {
  const mac = isMac ?? isMacPlatform();
  return (
    <div className="lc-sb-top" data-testid="sidebar-top-row" data-tauri-drag-region data-platform={mac ? "mac" : "other"}>
      <span className="lc-sb-lights" data-tauri-drag-region aria-hidden />
      <NavButtons onToggleSidebar={onToggleSidebar} pinned={pinned} />
      <span className="lc-sb-top-fill" data-tauri-drag-region />
    </div>
  );
}

/** Hidden sidebar (⌘B): only the toggle and search stay, next to the lights, over the grid. B175:
 *  hovering the toggle slides the sidebar in (the same overlay as the left-edge zone); a click pins it. */
export function HiddenSidebarCluster({
  onToggleSidebar,
  onOpenPalette,
  isMac,
  onPeek,
  onPeekCancel,
  peeking = false,
}: {
  onToggleSidebar: () => void;
  onOpenPalette: () => void;
  isMac?: boolean;
  onPeek?: () => void;
  onPeekCancel?: () => void;
  /** B243: the hover overlay is open - the toggle stays on top of it, still (shell.css). */
  peeking?: boolean;
}) {
  const mac = isMac ?? isMacPlatform();
  return (
    <div className="lc-shell-cluster" data-testid="hidden-sidebar-cluster" data-platform={mac ? "mac" : "other"} data-peek={peeking ? "" : undefined}>
      <NavButtons onToggleSidebar={onToggleSidebar} pinned={false} onToggleHover={onPeek} onToggleHoverEnd={onPeekCancel} />
      {/* B225: the usage where the search icon was (the palette stays on Mod+K) */}
      <CornerUsage fallback={onOpenPalette ? <SearchButton onOpenPalette={onOpenPalette} /> : null} />
      <IdleWaitChip />
    </div>
  );
}

/**
 * Windows / Linux: the window has no system frame (`decorations: false`), so it draws its own
 * minimize / maximize / close. B155 decision: the window's top-right corner, over the grid's
 * top-right pane header, aligned to that header's row (the pane makes room on its right).
 */
export function WindowCaptionButtons() {
  const [isMaximized, setIsMaximized] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      try {
        const m = await getCurrentWindow().isMaximized();
        if (!cancelled) setIsMaximized(m);
      } catch {
        /* no Tauri context (tests, a browser) */
      }
    };
    void refresh();
    let unlisten: Promise<(() => void) | null> = Promise.resolve(null);
    try {
      unlisten = getCurrentWindow()
        .onResized(() => void refresh())
        .catch(() => null);
    } catch {
      /* no Tauri context */
    }
    return () => {
      cancelled = true;
      void unlisten.then((u) => u?.());
    };
  }, []);
  const minimize = useCallback(() => void getCurrentWindow().minimize(), []);
  const maximize = useCallback(() => void getCurrentWindow().toggleMaximize(), []);
  const close = useCallback(() => void getCurrentWindow().close(), []);
  return (
    // B194: the notch around the buttons is window, so it drags the window like any empty header part
    <div className="lc-caption-btns" data-testid="window-caption-buttons" data-tauri-drag-region>
      <button type="button" className="lc-caption-btn" onClick={minimize} title="Minimize" aria-label="Minimize">
        <Minus size={12} strokeWidth={1.6} />
      </button>
      <button type="button" className="lc-caption-btn" onClick={maximize} title={isMaximized ? "Restore" : "Maximize"} aria-label={isMaximized ? "Restore" : "Maximize"}>
        {isMaximized ? <Copy size={11} strokeWidth={1.6} /> : <Square size={11} strokeWidth={1.4} />}
      </button>
      {/* s836 point 14 / F14: this is the button that kills the app - it says so. */}
      <button type="button" className="lc-caption-btn is-close" onClick={close} title="Close window" aria-label="Close">
        <X size={12} strokeWidth={1.8} />
      </button>
    </div>
  );
}

/** B217 (owner 2026-10-18: one number everywhere): how many panes wait for him - the panes that
 *  draw warm (`paneWarmthStore`), the same count the taskbar / Dock show. */
function useWarmCount(): number {
  const tabs = useTabsStore((s) => s.tabs);
  const levelByTab = usePaneWarmthStore((s) => s.levelByTab);
  const open = new Set(tabs.map((t) => t.tabId));
  return warmTabIds(levelByTab).filter((id) => open.has(id)).length;
}

/**
 * s825: the window title carries how many sessions need him - readable on the taskbar / in the
 * Dock's window list even when the launcher is minimized. B217 (owner 2026-10-18): the same number
 * as the taskbar / Dock - the panes that draw warm (a question, a finished turn not looked at).
 */
export function useAttentionWindowTitle(): void {
  const needsYou = useWarmCount();
  useEffect(() => {
    const title = windowTitle("Mizar", needsYou);
    document.title = title;
    try {
      // B326: on macOS a title change resets the traffic lights; the Rust command sets the title and
      // puts them back in the same main-thread turn (a refused command falls back to the window API).
      // Windows keeps the plain window API.
      if (isMacPlatform()) {
        void invoke("set_window_title", { title }).catch(() => getCurrentWindow().setTitle(title).catch(() => {}));
      } else {
        void getCurrentWindow().setTitle(title).catch(() => {});
      }
    } catch {
      /* no Tauri context */
    }
  }, [needsYou]);
}

function currentTaskbarPlatform(): TaskbarPlatform {
  if (isMacPlatform()) return "mac";
  if (isWindowsPlatform()) return "win";
  return "other";
}

/** The Tauri window, or null outside a Tauri context (a browser preview, a test without one). */
function taskbarWindow(): TaskbarWindow | null {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return null;
  try {
    return getCurrentWindow() as unknown as TaskbarWindow;
  } catch {
    return null;
  }
}

/**
 * B217 stage 3 (SPEC § 7): the window in the background. The taskbar button (Windows: overlay number
 * + progress bar) or the Dock tile (macOS: badge + progress bar) says how many panes wait for him and
 * whether sessions are working. Sent only when the state changes; every call is guarded
 * (`taskbar-apply.ts`), so a missing API or permission never throws.
 */
export function useTaskbarAttention(): void {
  // B406: the four stores are read in ONE snapshot whose value is the taskbar key, so the shell
  // re-renders only when the taskbar state changes - not on every activity heartbeat (the whole
  // `byTab` map is rewritten about once a second per working pane).
  const key = useSyncExternalStore(subscribeTaskbarStores, taskbarKeyNow);
  const applier = useRef<TaskbarApplier | null>(null);
  useEffect(() => {
    applier.current ??= createTaskbarApplier(taskbarWindow, currentTaskbarPlatform());
    void applier.current.apply(taskbarStateNow());
  }, [key]);
}

function subscribeTaskbarStores(onChange: () => void): () => void {
  const offs = [
    useTabsStore.subscribe(onChange),
    usePaneActivityStore.subscribe(onChange),
    usePtyAgentsStore.subscribe(onChange),
    usePaneWarmthStore.subscribe(onChange),
  ];
  return () => offs.forEach((off) => off());
}

function taskbarStateNow() {
  const tabs = useTabsStore.getState().tabs;
  const byTab = usePaneActivityStore.getState().byTab;
  const agents = usePtyAgentsStore.getState().bySession;
  // B217 review: the warm panes are the ones the panes DRAW warm (each PaneShell publishes its
  // `warmth()` level) - a seen turn is not counted, the active pane in a background window is, and
  // so is a subagent pane whose main turn ended unseen. The window title keeps its own count (§ 7).
  const levelByTab = usePaneWarmthStore.getState().levelByTab;
  const open = new Set(tabs.map((t) => t.tabId));
  const warmIds = new Set(warmTabIds(levelByTab).filter((id) => open.has(id)));
  const warm = warmIds.size;
  // Working: a turn in progress or a live subagent in the TUI footer (the panes a window close would
  // interrupt), or a background job the session still runs (B135) - unless that pane is warm, where
  // it counts as waiting.
  const working = new Set(
    [
      ...workingPanes(tabs, byTab, agents).map((p) => p.tabId),
      ...tabs.filter((t) => t.status === "ready" && (byTab[t.tabId]?.backgroundRunning ?? 0) > 0).map((t) => t.tabId),
    ].filter((id) => !warmIds.has(id)),
  ).size;
  return taskbarState(warm, working, currentTaskbarPlatform());
}

const taskbarKeyNow = (): string => taskbarKey(taskbarStateNow());
