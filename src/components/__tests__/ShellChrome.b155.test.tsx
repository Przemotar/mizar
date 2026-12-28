// @vitest-environment jsdom
//
// B155 (A4, owner 2026-10-13): the window has no top bar. These pin where its controls went:
// the sidebar's first row (lights' space + toggle + search, empty parts drag the window), the hidden
// sidebar's two buttons, Windows' own caption buttons, the window title's count, the theme inside
// Settings.
// FAILS BEFORE: `components/shell/ShellChrome.tsx` did not exist; the controls lived in TopBar.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
    minimize: async () => {},
    toggleMaximize: async () => {},
    close: async () => {},
    setTitle: async () => {},
  }),
}));

import { HiddenSidebarCluster, WindowCaptionButtons, useAttentionWindowTitle } from "@/components/shell/ShellChrome";
import { SidebarTop } from "@/components/sidebar/SidebarTop";
import { AppBar } from "@/components/top-bar/AppBar";
import { useTabsStore } from "@/stores/tabsStore";
import { SHORTCUTS } from "@/commands/registry";
import { appCss } from "@/__tests__/helpers/app-css";

afterEach(cleanup);
const SRC = join(__dirname, "..", "..");

describe("B155: no top bar", () => {
  it("the top bar's component is gone", () => {
    expect(existsSync(join(SRC, "components/top-bar/TopBar.tsx"))).toBe(false);
    expect(readFileSync(join(SRC, "App.tsx"), "utf8")).not.toMatch(/<TopBar\b/);
  });

  it("the panel's first row: who waits, search and the fold; its empty part drags the window", () => {
    const onToggle = vi.fn();
    const onSearch = vi.fn();
    const chrome = { isMac: true, pinned: true, onToggle, onSearch };
    const { rerender } = render(<SidebarTop chrome={chrome} waiting={2} />);
    const row = screen.getByTestId("sidebar-top-row");
    expect(row.hasAttribute("data-tauri-drag-region")).toBe(true);
    expect(row.querySelector(".fill")?.hasAttribute("data-tauri-drag-region")).toBe(true);
    fireEvent.click(screen.getByTestId("sidebar-toggle"));
    fireEvent.click(screen.getByTestId("sidebar-search"));
    expect([onToggle.mock.calls.length, onSearch.mock.calls.length]).toEqual([1, 1]);
    const next = () => screen.getByTestId("next-waiting") as HTMLButtonElement;
    expect(next().textContent).toContain("2need you");
    rerender(<SidebarTop chrome={chrome} waiting={0} />);
    expect(next().disabled).toBe(true);
    expect(next().textContent).toBe("Nobody is waiting");
  });

  // B175 (owner 2026-10-13: "hovering the left panel's button does not show it at the side, as we
  // analysed from the Claude app"): the hidden sidebar's toggle starts the same overlay as the edge zone.
  it("hovering the hidden sidebar's toggle asks for the overlay; leaving cancels a pending one", () => {
    const onPeek = vi.fn();
    const onPeekCancel = vi.fn();
    render(<HiddenSidebarCluster isMac onToggleSidebar={() => {}} onOpenPalette={() => {}} onPeek={onPeek} onPeekCancel={onPeekCancel} />);
    fireEvent.pointerEnter(screen.getByTestId("sidebar-toggle"));
    expect(onPeek).toHaveBeenCalledTimes(1);
    fireEvent.pointerLeave(screen.getByTestId("sidebar-toggle"));
    expect(onPeekCancel).toHaveBeenCalledTimes(1);
  });

  // B176 (owner 2026-10-13): the toggle is the only hover trigger - no left-edge zone.
  it("App wires the hidden toggle's hover to the overlay, and has no left-edge zone", () => {
    const app = readFileSync(join(SRC, "App.tsx"), "utf8");
    expect(app).toMatch(/onPeek=\{sidebar\.peekStart\}/);
    expect(app).toMatch(/onPeekCancel=\{sidebar\.peekCancel\}/);
    expect(app).not.toMatch(/sidebar-edge-zone|lc-sb-hot/);
  });

  it("the hidden sidebar keeps exactly the toggle and search", () => {
    render(<HiddenSidebarCluster isMac={false} onToggleSidebar={() => {}} onOpenPalette={() => {}} />);
    const cluster = screen.getByTestId("hidden-sidebar-cluster");
    expect(cluster.getAttribute("data-platform")).toBe("other");
    expect(cluster.querySelectorAll("button")).toHaveLength(2);
    expect(screen.getByTestId("sidebar-toggle").getAttribute("aria-pressed")).toBe("false");
  });

  it("Windows / Linux draw minimize, maximize and a close that says it closes the window", () => {
    render(<WindowCaptionButtons />);
    const box = screen.getByTestId("window-caption-buttons");
    expect(box.querySelectorAll("button")).toHaveLength(3);
    expect(screen.getByTitle("Close window")).toBeTruthy();
  });

  it("B194: the empty part of the buttons' box drags the window", () => {
    render(<WindowCaptionButtons />);
    expect(screen.getByTestId("window-caption-buttons").hasAttribute("data-tauri-drag-region")).toBe(true);
  });

  it("the window title counts the panes that wait for him - the warm ones, as the taskbar (B217)", async () => {
    const { usePaneWarmthStore } = await import("@/stores/paneWarmthStore");
    useTabsStore.setState({
      tabs: [
        { tabId: "a", agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {} },
        { tabId: "b", agentId: "beta", label: "beta", session: null, status: "ready", overrides: {} },
      ] as never,
      activeTabId: "a",
    });
    // b waits (warm); a finished turn he has already seen draws plain and is not counted;
    // a closed tab's leftover entry is not counted either
    usePaneWarmthStore.setState({ levelByTab: { b: 0.6, a: 0, gone: 1 } } as never);
    function Probe() {
      useAttentionWindowTitle();
      return null;
    }
    render(<Probe />);
    expect(document.title).toBe("● 1 · Mizar");
  });

  // B173 (owner 2026-10-13): no Performance HUD button in the footer;
  // the HUD itself stays (Ctrl+Shift+P, Settings > Interface).
  it("the footer has no Performance HUD button", async () => {
    const { usePerfHudStore } = await import("@/stores/perfHudStore");
    usePerfHudStore.getState().setOpen(true);
    try {
      render(<AppBar onOpenSettings={() => {}} />);
      expect(screen.queryByTestId("footer-perf-hud")).toBeNull();
    } finally {
      usePerfHudStore.getState().setOpen(false);
    }
  });

  it("Ctrl/Cmd+J, the next session that waits, stands in the shortcut list", () => {
    expect(SHORTCUTS.some((x) => x.combo.join("+") === "Ctrl+J")).toBe(true);
  });
});
