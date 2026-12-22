// @vitest-environment jsdom
//
// B912: two clean reviewers of the running app found the "+" menu open for good (no Esc, no press
// beside it) and one Esc in "View settings" also asking to interrupt the turn under it. The rule: the
// Esc that closes a small floating thing is that thing's alone; the pane under it never hears it.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@/lib/tauri", async (orig) => ({ ...(await orig<Record<string, unknown>>()), writeSession: vi.fn(async () => {}) }));
vi.mock("../session/ResumeList", () => ({ ResumeList: () => null }));

import { PaneInput } from "../pane-input/PaneInput";
import { ViewSettings } from "../pane/ViewSettings";
import { RecentAllDialog } from "../session/RecentAllDialog";
import { escapeInterruptsPane } from "@/lib/interrupt-target";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

const TAB = { tabId: "tab-1", agentId: "alpha", label: "alpha", status: "ready", overrides: {}, session: { session_id: "s1", working_dir: "/w", agent_id: "alpha" } } as unknown as Tab;

/** What a pane does with an Esc (use-stream-listeners): a listener on the window, asking the one rule. */
const interrupts = vi.fn();
const paneListener = (e: KeyboardEvent) => {
  if (escapeInterruptsPane(e, document.querySelector(".lc-pane"), true)) interrupts();
};

beforeEach(() => {
  interrupts.mockReset();
  window.localStorage.clear();
  window.addEventListener("keydown", paneListener);
});
afterEach(() => {
  window.removeEventListener("keydown", paneListener);
  cleanup();
});

const pane = (child: React.ReactNode) => render(<div className="lc-pane">{child}<p>the conversation</p></div>);

describe("B912: a small menu closes, and its Esc is its own", () => {
  it("the + menu: Esc in the message field closes it and interrupts nothing; the next Esc is the pane's", () => {
    pane(<PaneInput tab={TAB} />);
    fireEvent.click(screen.getByTestId("composer-plus"));
    expect(screen.queryByTestId("composer-plus-menu")).not.toBeNull();
    fireEvent.keyDown(screen.getByTestId("composer"), { key: "Escape" });
    expect(screen.queryByTestId("composer-plus-menu")).toBeNull();
    expect(interrupts).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByText("the conversation"), { key: "Escape" });
    expect(interrupts).toHaveBeenCalledTimes(1);
  });

  it("the + menu: a press in the conversation or in the field closes it; the button still toggles", () => {
    pane(<PaneInput tab={TAB} />);
    for (const beside of [screen.getByText("the conversation"), screen.getByTestId("composer")]) {
      fireEvent.click(screen.getByTestId("composer-plus"));
      fireEvent.mouseDown(beside);
      expect(screen.queryByTestId("composer-plus-menu")).toBeNull();
    }
    const plus = screen.getByTestId("composer-plus");
    for (const open of [true, false]) {
      fireEvent.mouseDown(plus);
      fireEvent.click(plus);
      expect(screen.queryByTestId("composer-plus-menu") !== null).toBe(open);
    }
  });

  it("View settings: one Esc closes it and asks nothing about the turn", () => {
    const onOpenChange = vi.fn();
    pane(<ViewSettings open onOpenChange={onOpenChange} paneSounds={{ on: true, toggle: () => {} }} />);
    fireEvent.keyDown(screen.getByTestId("pane-sounds"), { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(interrupts).not.toHaveBeenCalled();
  });

  it("the old conversations window closes once the picked one is open", () => {
    const onClose = vi.fn();
    render(<RecentAllDialog onClose={onClose} />);
    act(() => useTabsStore.setState({ tabs: [TAB], activeTabId: "tab-1" }));
    expect(onClose).toHaveBeenCalled();
  });
});
