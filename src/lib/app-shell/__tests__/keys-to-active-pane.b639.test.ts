// @vitest-environment jsdom
//
// E12 / B639 (report 2026-11-24-1833): after a pane closed, a click into another pane while the grid
// still moved landed beside its composer - the pane became the active one but the focus stayed on the
// page and what he typed went nowhere. A character typed with the focus nowhere goes to the active
// pane's composer; a focused field, a shortcut, a non-character key and an open overlay keep theirs.

import { describe, it, expect, vi, beforeEach } from "vitest";

let dialogOpen = false;
vi.mock("@/components/ui/Dialog", () => ({ anyDialogOpen: () => dialogOpen }));

import { handleGlobalShortcut, type ShortcutContext } from "../global-shortcuts";
import { useInboxStore } from "@/stores/inboxStore";

const ctx = (over: Partial<ShortcutContext> = {}): ShortcutContext => ({
  overlayOpen: false,
  togglePalette: vi.fn(),
  toggleShortcuts: vi.fn(),
  toggleSettings: vi.fn(),
  toggleSearch: vi.fn(),
  toggleSidebar: vi.fn(),
  ...over,
});

const key = (k: string, mods: Partial<KeyboardEventInit> = {}) => new KeyboardEvent("keydown", { key: k, bubbles: true, ...mods });

let boxA: HTMLTextAreaElement;
let boxB: HTMLTextAreaElement;
beforeEach(() => {
  dialogOpen = false;
  document.body.innerHTML = `
    <div class="lc-grid">
      <div class="lc-pane"><textarea class="lc-input-text" id="a"></textarea></div>
      <div class="lc-pane active"><button id="btn">x</button><textarea class="lc-input-text" id="b"></textarea></div>
    </div>`;
  boxA = document.getElementById("a") as HTMLTextAreaElement;
  boxB = document.getElementById("b") as HTMLTextAreaElement;
  (document.activeElement as HTMLElement | null)?.blur();
});

describe("E12 B639: keys typed with the focus nowhere go to the active pane", () => {
  it("a character with the focus on the page lands in the active pane's composer", () => {
    expect(document.activeElement).toBe(document.body);
    handleGlobalShortcut(key("h"), ctx());
    expect(document.activeElement).toBe(boxB);
  });

  // B628 (E20): E on an Inbox row settles it and the row leaves with the focus - the key was the
  // row's, not typing, so the focus stays out of the composer (the row's Ctrl+Z Undo needs it)
  it("a key something already handled does not pull the focus into a composer", () => {
    const e = key("e", { cancelable: true });
    e.preventDefault();
    handleGlobalShortcut(e, ctx());
    expect(document.activeElement).toBe(document.body);
  });

  // B628 (E20): Ctrl+Z takes an Inbox row action back while its Undo shows; a text field keeps its own
  it("Ctrl+Z runs the Inbox's Undo outside a text field, never inside one", () => {
    const revert = vi.fn();
    useInboxStore.setState({ undo: { id: 1, verb: "Settled", name: "alpha", revert } });
    boxA.focus();
    handleGlobalShortcut(key("z", { ctrlKey: true, cancelable: true }), ctx());
    expect(revert).not.toHaveBeenCalled();
    boxA.blur();
    const e = key("z", { ctrlKey: true, cancelable: true });
    handleGlobalShortcut(e, ctx());
    expect(revert).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
    expect(useInboxStore.getState().undo).toBeNull();
  });

  it("a focused field keeps its keys", () => {
    boxA.focus();
    handleGlobalShortcut(key("h"), ctx());
    expect(document.activeElement).toBe(boxA);
  });

  it("a focused button keeps its keys (space presses it)", () => {
    const btn = document.getElementById("btn") as HTMLButtonElement;
    btn.focus();
    handleGlobalShortcut(key(" "), ctx());
    expect(document.activeElement).toBe(btn);
  });

  it("shortcuts and non-character keys do not move the focus", () => {
    handleGlobalShortcut(key("PageUp"), ctx());
    handleGlobalShortcut(key("Enter"), ctx());
    handleGlobalShortcut(key("a", { altKey: true }), ctx());
    handleGlobalShortcut(key("c", { ctrlKey: true }), ctx());
    expect(document.activeElement).toBe(document.body);
  });

  it("an open overlay or dialog keeps the keys", () => {
    handleGlobalShortcut(key("h"), ctx({ overlayOpen: true }));
    expect(document.activeElement).toBe(document.body);
    dialogOpen = true;
    handleGlobalShortcut(key("h"), ctx());
    expect(document.activeElement).toBe(document.body);
  });

  it("a disabled composer (a pane still starting) is left alone", () => {
    boxB.disabled = true;
    handleGlobalShortcut(key("h"), ctx());
    expect(document.activeElement).toBe(document.body);
  });
});
