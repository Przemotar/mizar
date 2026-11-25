// @vitest-environment jsdom
//
// B256 (owner report 2026-10-20 11:55): "When I take a message back with Esc it returns to the box,
// I fix it and send - and then both the old and the new message go." His transcript: the first send
// alone, then ONE record `<old>\n\n<new>`; the launcher log: that second write was 62 bytes, the two
// texts joined - so the launcher's own box held the old text twice (Claude Code's line was empty).
// Two holes, both closed here:
// - the draft was saved 400 ms after the last change and an unmount threw the pending save away, so
//   a box remounted right after a send opened on the message already sent;
// - an insert that hands the maintainer's words back (the Esc rewind) was added again to a box already holding them.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
const writeSession = vi.fn(async (_sessionId: string, _data: string) => {});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (sessionId: string, data: string) => writeSession(sessionId, data),
}));

import { PaneInput } from "../pane-input/PaneInput";
import { mergeInsert } from "../pane-input/use-composer-effects";
import { readDraft, writeDraft } from "@/lib/draft-store";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

const tab: Tab = {
  tabId: "tab-b256",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s-b256", working_dir: "/w", agent_id: "alpha" } as Tab["session"],
};

const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  writeDraft(tab.tabId, "");
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
  useTabsStore.setState({ tabs: [tab] });
  writeSession.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("B256 the words handed back never land in the box twice", () => {
  it("a rewind insert is not added to a box that already holds it", () => {
    expect(mergeInsert("Ok. first try", "Ok. first try", { name: "interrupted" })).toBe("Ok. first try");
    expect(mergeInsert("Ok.  first\ntry", "Ok. first try", { name: "interrupted" })).toBe("Ok.  first\ntry");
  });

  it("other text in the box still gets the words after a blank line", () => {
    expect(mergeInsert("beta", "Ok. first try", { name: "interrupted" })).toBe("beta\n\nOk. first try");
    expect(mergeInsert("", "Ok. first try", { name: "interrupted" })).toBe("Ok. first try");
  });

  it("a library prompt inserted on purpose is added even when the same text is there", () => {
    expect(mergeInsert("gamma", "gamma", { name: "library" })).toBe("gamma\n\ngamma");
    expect(mergeInsert("see", "/opt/a.txt", { inline: true, name: "dropped-files" })).toBe("see /opt/a.txt");
  });
});

describe("B256 a box remounted right after a send opens empty", () => {
  it("the sent message is not read back from a stale draft", async () => {
    const first = render(<PaneInput tab={tab} />);
    fireEvent.change(box(), { target: { value: "Ok. first try" } });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(readDraft(tab.tabId)).toBe("Ok. first try");
    fireEvent.keyDown(box(), { key: "Enter" });
    await act(async () => {});
    expect(writeSession).toHaveBeenCalledTimes(1);
    // remount inside the 400 ms debounce (a card, a layout change)
    first.unmount();
    expect(readDraft(tab.tabId)).toBe("");
    render(<PaneInput tab={tab} />);
    expect(box().value).toBe("");
  });

  it("text typed just before an unmount survives it", () => {
    const first = render(<PaneInput tab={tab} />);
    fireEvent.change(box(), { target: { value: "half a thought" } });
    first.unmount();
    expect(readDraft(tab.tabId)).toBe("half a thought");
  });

  it("a closed pane leaves no draft behind", () => {
    const first = render(<PaneInput tab={tab} />);
    fireEvent.change(box(), { target: { value: "half a thought" } });
    writeDraft(tab.tabId, "");
    useTabsStore.setState({ tabs: [] });
    first.unmount();
    expect(readDraft(tab.tabId)).toBe("");
  });
});
