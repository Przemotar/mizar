// @vitest-environment jsdom
//
// B440 (the maintainer's pick 2026-11-02): while B425's note is up (a prompt no reader recognised on a newer
// Claude Code), the pane reads as a question - the menu flag holds the drain, `asksDecision` lights
// the "needs you" warmth, and the input box gives way to the lock that points at the terminal
// (PaneInput's question lock), so nothing is typed into the unread prompt. The note going clears it.

import { describe, it, expect, afterEach } from "vitest";
import { renderHook, act, cleanup } from "@testing-library/react";
import type { Tab } from "@/stores/tabsStore";
import { useTuiScreenState } from "../use-tui-screen-state";
import { usePaneActivityStore, asksDecision } from "@/stores/paneActivityStore";
import { useUnreadScreenStore } from "@/stores/unreadScreenStore";

const tab = { tabId: "t1", session: { session_id: "s1" } } as unknown as Tab;
const note = { installed: "9.9.9", tested: "2.1.316" } as never;

afterEach(() => {
  cleanup();
  useUnreadScreenStore.getState().clearSession("s1");
  usePaneActivityStore.getState().clear("t1");
});

describe("B440 an unread prompt reads as a question", () => {
  it("the note opens the menu flag and asks; its end closes both", () => {
    renderHook(() => useTuiScreenState({ tab }));
    expect(usePaneActivityStore.getState().menuOpenByTab.t1).toBeFalsy();
    act(() => useUnreadScreenStore.getState().setNote("s1", note));
    const s = usePaneActivityStore.getState();
    expect(s.menuOpenByTab.t1).toBe(true);
    expect(asksDecision(s, "t1")).toBe(true);
    expect(s.startupDialogByTab.t1).toBeFalsy();
    act(() => useUnreadScreenStore.getState().setNote("s1", null));
    expect(usePaneActivityStore.getState().menuOpenByTab.t1).toBeFalsy();
  });

  it("another session's note does not touch this pane", () => {
    renderHook(() => useTuiScreenState({ tab }));
    act(() => useUnreadScreenStore.getState().setNote("s2", note));
    expect(usePaneActivityStore.getState().menuOpenByTab.t1).toBeFalsy();
    useUnreadScreenStore.getState().clearSession("s2");
  });

});
