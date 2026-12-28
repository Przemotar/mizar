// @vitest-environment jsdom
//
// B83 - the window-wide shortcuts, pinned when they moved out of App.tsx (no test covered them
// there). Each key's effect, the overlay gate that keeps keys from acting behind an open overlay,
// the two toggles that stay live through it, AltGr, and a focused text field.

import { describe, it, expect, vi, beforeEach } from "vitest";

const closeTabWithConfirm = vi.fn();
const openReportForCurrentPane = vi.fn();
const toggleSoundsMuted = vi.fn();
const jumpUserMessage = vi.fn();
const exportConversation = vi.fn();
let dialogOpen = false;
let waiting: Array<{ tabId: string }> = [];

const goToNextWaiting = vi.hoisted(() => vi.fn());
vi.mock("@/lib/open-session-item", () => ({ goToNextWaiting }));
vi.mock("@/lib/close-guard", () => ({ closeTabWithConfirm: (id: string) => closeTabWithConfirm(id) }));
vi.mock("@/lib/report-events", () => ({ openReportForCurrentPane: () => openReportForCurrentPane() }));
vi.mock("@/lib/attention", () => ({ toggleSoundsMuted: () => toggleSoundsMuted(), waitingTabs: () => waiting }));
vi.mock("@/lib/pane-actions", () => ({
  jumpUserMessage: (...a: unknown[]) => jumpUserMessage(...a),
  exportConversation: (...a: unknown[]) => exportConversation(...a),
}));
vi.mock("@/components/ui/Dialog", () => ({ anyDialogOpen: () => dialogOpen }));

import { handleGlobalShortcut, type ShortcutContext } from "../global-shortcuts";
import { useTabsStore } from "@/stores/tabsStore";
import { usePerfHudStore } from "@/stores/perfHudStore";

const store = {
  setActive: vi.fn(),
  landOn: vi.fn(),
  restoreTab: vi.fn(),
  minimizeTab: vi.fn(),
  toggleSolo: vi.fn(),
  openTab: vi.fn(() => Promise.resolve()),
};

function ctx(over: Partial<ShortcutContext> = {}): ShortcutContext {
  return {
    overlayOpen: false,
    togglePalette: vi.fn(),
    toggleShortcuts: vi.fn(),
    toggleSettings: vi.fn(),
    toggleSearch: vi.fn(),
    toggleSidebar: vi.fn(),
    ...over,
  };
}

function key(k: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean; code?: string; altGr?: boolean } = {}) {
  const e = new KeyboardEvent("keydown", {
    key: k,
    code: mods.code ?? "",
    ctrlKey: !!mods.ctrl,
    shiftKey: !!mods.shift,
    altKey: !!mods.alt,
    cancelable: true,
  });
  if (mods.altGr) Object.defineProperty(e, "getModifierState", { value: (m: string) => m === "AltGraph" });
  return e;
}

beforeEach(() => {
  vi.clearAllMocks();
  dialogOpen = false;
  waiting = [];
  document.body.innerHTML = "";
  useTabsStore.setState({
    tabs: [
      { tabId: "t1", agentId: "alpha", label: "alpha", status: "ready", overrides: { model: "opus" }, session: { session_id: "s1", agent_id: "alpha", working_dir: "/w/alpha", spawned_at: "" } },
      { tabId: "t2", agentId: "beta", label: "beta", status: "ready", overrides: {}, minimized: true },
    ],
    activeTabId: "t1",
    ...store,
  } as never);
});

describe("B83 global shortcuts", () => {
  it("Ctrl+K, Ctrl+, and Ctrl+Shift+F toggle the palette, Settings and search", () => {
    const c = ctx();
    handleGlobalShortcut(key("k", { ctrl: true }), c);
    handleGlobalShortcut(key(",", { ctrl: true }), c);
    handleGlobalShortcut(key("F", { ctrl: true, shift: true }), c);
    expect(c.togglePalette).toHaveBeenCalledTimes(1);
    expect(c.toggleSettings).toHaveBeenCalledTimes(1);
    expect(c.toggleSearch).toHaveBeenCalledTimes(1);
  });

  it("? opens the shortcut list, but not while typing in a field", () => {
    const c = ctx();
    handleGlobalShortcut(key("?"), c);
    expect(c.toggleShortcuts).toHaveBeenCalledTimes(1);
    const input = document.createElement("textarea");
    document.body.appendChild(input);
    input.focus();
    handleGlobalShortcut(key("?"), c);
    expect(c.toggleShortcuts).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+B toggles the sidebar - even with an overlay open - but not from a text field", () => {
    const c = ctx({ overlayOpen: true });
    handleGlobalShortcut(key("b", { ctrl: true }), c);
    expect(c.toggleSidebar).toHaveBeenCalledTimes(1);
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    handleGlobalShortcut(key("b", { ctrl: true }), c);
    expect(c.toggleSidebar).toHaveBeenCalledTimes(1);
  });

  it("an open overlay or shell dialog blocks every key but the palette and help toggles", () => {
    for (const viaDialog of [false, true]) {
      vi.clearAllMocks();
      dialogOpen = viaDialog;
      const c = ctx({ overlayOpen: !viaDialog });
      handleGlobalShortcut(key("w", { ctrl: true }), c);
      handleGlobalShortcut(key("1", { ctrl: true }), c);
      handleGlobalShortcut(key(",", { ctrl: true }), c);
      expect(closeTabWithConfirm).not.toHaveBeenCalled();
      expect(store.setActive).not.toHaveBeenCalled();
      expect(c.toggleSettings).not.toHaveBeenCalled();
      handleGlobalShortcut(key("K", { ctrl: true }), c);
      handleGlobalShortcut(key("?"), c);
      expect(c.togglePalette).toHaveBeenCalledTimes(1);
      expect(c.toggleShortcuts).toHaveBeenCalledTimes(1);
      dialogOpen = false;
    }
  });

  it("Ctrl+W closes the active pane through the confirm", () => {
    handleGlobalShortcut(key("w", { ctrl: true }), ctx());
    expect(closeTabWithConfirm).toHaveBeenCalledWith("t1");
  });

  // B183 (1): a keyboard jump lands (landOn: the landing light); (14) a restore flies from the chip
  it("Ctrl+1 activates pane 1; Ctrl+2 restores the minimized pane 2; Ctrl+9 with no pane does nothing", () => {
    handleGlobalShortcut(key("1", { ctrl: true }), ctx());
    expect(store.landOn).toHaveBeenCalledWith("t1");
    handleGlobalShortcut(key("2", { ctrl: true }), ctx());
    expect(store.restoreTab).toHaveBeenCalledWith("t2");
    const e = key("9", { ctrl: true });
    handleGlobalShortcut(e, ctx());
    expect(e.defaultPrevented).toBe(false);
  });

  it("Ctrl+M solos the active pane; Ctrl+Shift+M minimizes it", () => {
    handleGlobalShortcut(key("m", { ctrl: true }), ctx());
    expect(store.toggleSolo).toHaveBeenCalledWith("t1");
    handleGlobalShortcut(key("M", { ctrl: true, shift: true }), ctx());
    expect(store.minimizeTab).toHaveBeenCalledWith("t1");
    expect(store.toggleSolo).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+Alt+R reports, Ctrl+Alt+M mutes - by key code - and AltGr is never a shortcut", () => {
    handleGlobalShortcut(key("®", { ctrl: true, alt: true, code: "KeyR" }), ctx());
    handleGlobalShortcut(key("µ", { ctrl: true, alt: true, code: "KeyM" }), ctx());
    expect(openReportForCurrentPane).toHaveBeenCalledTimes(1);
    expect(toggleSoundsMuted).toHaveBeenCalledTimes(1);
    handleGlobalShortcut(key("µ", { ctrl: true, alt: true, code: "KeyM", altGr: true }), ctx());
    handleGlobalShortcut(key("®", { ctrl: true, alt: true, code: "KeyR", altGr: true }), ctx());
    expect(openReportForCurrentPane).toHaveBeenCalledTimes(1);
    expect(toggleSoundsMuted).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+Shift+P toggles the perf HUD", () => {
    const toggle = vi.fn();
    usePerfHudStore.setState({ toggle } as never);
    handleGlobalShortcut(key("P", { ctrl: true, shift: true }), ctx());
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  // B264 (owner 2026-10-21): the Normal / Debug usage mode is gone - Ctrl+O is not a launcher key.
  it("Ctrl+O is left alone", () => {
    const e = key("o", { ctrl: true });
    handleGlobalShortcut(e, ctx());
    expect(e.defaultPrevented).toBe(false);
  });

  it("B911: Ctrl+J goes to the next session that waits, and the key goes no further", () => {
    const e = key("j", { ctrl: true });
    handleGlobalShortcut(e, ctx());
    expect(goToNextWaiting).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });

  it("Alt+Up jumps to the previous own message of the active session, not inside a terminal", () => {
    handleGlobalShortcut(key("ArrowUp", { alt: true }), ctx());
    expect(jumpUserMessage).toHaveBeenCalledWith("s1", "prev");
    const term = document.createElement("div");
    term.className = "xterm";
    document.body.appendChild(term);
    const e = key("ArrowDown", { alt: true });
    Object.defineProperty(e, "target", { value: term });
    handleGlobalShortcut(e, ctx());
    expect(jumpUserMessage).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+Shift+T opens another session of the active pane's project with its overrides", () => {
    handleGlobalShortcut(key("T", { ctrl: true, shift: true }), ctx());
    expect(store.openTab).toHaveBeenCalledWith("alpha", "alpha", { model: "opus" });
  });

  it("Ctrl+Shift+E downloads the active pane's conversation through the pane's own exporter", () => {
    handleGlobalShortcut(key("E", { ctrl: true, shift: true }), ctx());
    expect(exportConversation).toHaveBeenCalledWith("s1", "download");
  });

  it("a key with no Ctrl and no binding does nothing", () => {
    const e = key("w");
    handleGlobalShortcut(e, ctx());
    expect(e.defaultPrevented).toBe(false);
    expect(closeTabWithConfirm).not.toHaveBeenCalled();
  });
});

// B776 (Mac code review 2.12): on the Mac the app's modifier is Cmd alone. Control+K is the text
// field's delete-to-end-of-line there, and Control+W / Control+M are terminal habits.
describe("B776 - Control is not Cmd on the Mac", () => {
  const press = (k: string, mods: { meta?: boolean; ctrl?: boolean }) =>
    new KeyboardEvent("keydown", { key: k, metaKey: !!mods.meta, ctrlKey: !!mods.ctrl, bubbles: true, cancelable: true });

  it("Control+K / Control+W leave the field alone; Cmd+K opens the palette", () => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const c = ctx();
    const ctrlK = press("k", { ctrl: true });
    handleGlobalShortcut(ctrlK, c);
    expect(c.togglePalette).not.toHaveBeenCalled();
    expect(ctrlK.defaultPrevented).toBe(false);
    const ctrlW = press("w", { ctrl: true });
    handleGlobalShortcut(ctrlW, c);
    expect(ctrlW.defaultPrevented).toBe(false);
    handleGlobalShortcut(press("k", { meta: true }), c);
    expect(c.togglePalette).toHaveBeenCalledTimes(1);
    platform.mockRestore();
  });

  it("elsewhere Ctrl+K still opens it", () => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const c = ctx();
    handleGlobalShortcut(press("k", { ctrl: true }), c);
    expect(c.togglePalette).toHaveBeenCalledTimes(1);
    platform.mockRestore();
  });
});
