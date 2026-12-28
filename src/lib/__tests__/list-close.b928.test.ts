// @vitest-environment jsdom
// B928: the closes of the list, from the independent review of 2026-12-28: each keeps its own Undo, a
// session opened again is never ended, Undo never makes a second pane, and a close ends without a list.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const end = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", async (orig) => ({ ...(await orig<typeof import("@/lib/tauri")>()), endBackgroundSession: end }));

import { closeFromList } from "@/lib/list-close";
import { UNDO_MS, useInboxStore } from "@/stores/inboxStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

const pane = (uuid: string, over: Partial<Tab> = {}): Tab => ({ tabId: `tab-${uuid}`, agentId: "alpha", label: "alpha", status: "ready", overrides: {}, session: { session_id: uuid, working_dir: "/mock/alpha", keepable: true }, ...over }) as unknown as Tab;
const closeTab = vi.fn((id: string) => {
  useTabsStore.setState((s) => ({ tabs: s.tabs.filter((t) => t.tabId !== id) }));
  return Promise.resolve();
});
const openTab = vi.fn((_a: string, _l: string, o: { resume_uuid?: string }) => {
  useTabsStore.setState((s) => ({ tabs: [...s.tabs, pane(o.resume_uuid!, { tabId: `again-${o.resume_uuid}` })] }));
  return Promise.resolve();
});
const landOn = vi.fn();
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  for (const f of [end, closeTab, openTab, landOn]) f.mockClear();
  end.mockResolvedValue(true);
  useInboxStore.setState({ undo: null, closes: [], closing: {} });
  useTabsStore.setState({ tabs: [pane("a"), pane("b")], closeTab, openTab, landOn } as never);
});
afterEach(() => vi.useRealTimers());

describe("B928 closing from the list", () => {
  it("a second close leaves the first its own time and Undo", async () => {
    closeFromList([{ uuid: "a", name: "a", tab: pane("a") }]);
    await later(1000);
    closeFromList([{ uuid: "b", name: "b", tab: pane("b") }]);
    expect(end).not.toHaveBeenCalled();
    useInboxStore.getState().undoClose(useInboxStore.getState().closes[0]!.id);
    await later(UNDO_MS + 1);
    expect(end.mock.calls).toEqual([["b"]]);
    expect(useTabsStore.getState().tabs.map((t) => t.tabId)).toEqual(["again-a"]);
  });

  it("a session he opened again before the end stays", async () => {
    closeFromList([{ uuid: "a", name: "a", tab: pane("a") }]);
    useTabsStore.setState((s) => ({ tabs: [...s.tabs, pane("a", { tabId: "recent", session: null, overrides: { resume_uuid: "a" } })] }));
    await later(UNDO_MS + 1);
    expect(end).not.toHaveBeenCalled();
    expect(useInboxStore.getState().closing).toEqual({});
  });

  it("Undo of a session that already has a pane brings that one up", async () => {
    closeFromList([{ uuid: "a", name: "a", tab: pane("a") }]);
    useTabsStore.setState((s) => ({ tabs: [...s.tabs, pane("a", { tabId: "recent" })] }));
    useInboxStore.getState().runUndo();
    await later(0);
    expect(openTab).not.toHaveBeenCalled();
    expect(landOn).toHaveBeenCalledWith("recent");
  });

  it("Undo waits for the old pane's close before it opens the new one", async () => {
    let done = () => {};
    closeTab.mockImplementationOnce(() => new Promise<void>((r) => (done = r)));
    useTabsStore.setState({ tabs: [] });
    closeFromList([{ uuid: "a", name: "a", tab: pane("a") }]);
    useInboxStore.getState().runUndo();
    await later(10);
    expect(openTab).not.toHaveBeenCalled();
    done();
    await later(0);
    expect(openTab).toHaveBeenCalledOnce();
  });
});
