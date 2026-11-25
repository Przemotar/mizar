// @vitest-environment jsdom
//
// L12 point 5 (owner, s843 19:10): "The question card must replace the input box and block
// sending until answered (Claude Code's TUI does this)."
//
// FAILS BEFORE: the composer kept its textarea while a menu was open (the card lived only inside
// the scrolling transcript).
//
// Point 6's pins (the "Unanswered" bar above the input) were REMOVED at T1769 point 4.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));

import { PaneInput } from "../pane-input/PaneInput";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useComposerStore, __resetComposerStore } from "@/stores/composerStore";
import type { Tab } from "@/stores/tabsStore";

const tab: Tab = {
  tabId: "tab-1",
  agentId: "worker",
  label: "worker",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/w", agent_id: "worker" } as Tab["session"],
};

beforeEach(() => {
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
  __resetComposerStore();
});
afterEach(cleanup);

describe("the composer while a question is open", () => {
  it("THE CASE: the input box is replaced by the question's slot, so there is nothing to type into", () => {
    usePaneActivityStore.getState().setMenuOpen("tab-1", true);
    render(<PaneInput tab={tab} />);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByTestId("composer-question-lock")).toBeTruthy();
    // The card itself is portaled here by the pane (it owns the keystroke plans).
    expect(screen.getByTestId("composer-auq-slot")).toBeTruthy();
    // L15 point 2 (owner s845): the chrome line that repeated this in words is gone - the card's
    // own hint line is the only one now. What the lock still owes is the missing input box.
    expect(screen.queryByText(/sending is blocked until then/i)).toBeNull();
  });

  it("publishes that slot so the pane has one place to render the card", () => {
    usePaneActivityStore.getState().setMenuOpen("tab-1", true);
    render(<PaneInput tab={tab} />);
    expect(useComposerStore.getState().auqSlotByTab["tab-1"]).toBeInstanceOf(HTMLElement);
  });

  it("and the input box is back the moment the question is answered", () => {
    render(<PaneInput tab={tab} />);
    expect(screen.getByRole("textbox")).toBeTruthy();
    expect(screen.queryByTestId("composer-question-lock")).toBeNull();
  });
});
