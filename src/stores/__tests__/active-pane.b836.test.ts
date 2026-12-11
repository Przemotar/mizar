// B836: the active pane stood where he could not see it - another pane
// made active in Full window stayed parked off screen, and closing a pane could put the focus on one in
// the dock. FAILS BEFORE on both.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/tauri", () => ({ closeSession: async () => undefined, spawnSession: async () => ({}) }));

import { useTabsStore, type Tab } from "@/stores/tabsStore";

const tab = (id: string, minimized = false): Tab => ({ tabId: id, agentId: id, label: id, session: null, status: "ready", overrides: {}, minimized }) as Tab;
const focus = () => [useTabsStore.getState().activeTabId, useTabsStore.getState().soloTabId];

describe("B836 - the active pane is one he can see", () => {
  beforeEach(() => useTabsStore.setState({ tabs: [tab("a"), tab("b"), tab("docked", true)], activeTabId: "a", soloTabId: null }));

  it("Full window moves onto the pane made active: a click, a jump, a docked pane brought back", () => {
    useTabsStore.getState().toggleSolo("a");
    useTabsStore.getState().setActive("b");
    expect(focus()).toEqual(["b", "b"]);
    useTabsStore.getState().landOn("docked");
    expect(focus()).toEqual(["docked", "docked"]);
  });

  it("the grid stays the grid, and leaving Full window leaves it", () => {
    useTabsStore.getState().setActive("b");
    expect(focus()).toEqual(["b", null]);
    useTabsStore.getState().toggleSolo("b");
    useTabsStore.getState().toggleSolo("b");
    useTabsStore.getState().setActive("a");
    expect(focus()).toEqual(["a", null]);
  });

  it("closing the active pane gives the focus to one on screen, never to the dock", async () => {
    await useTabsStore.getState().closeTab("a");
    expect(focus()[0]).toBe("b");
    await useTabsStore.getState().closeTab("b");
    expect(focus()[0]).toBeNull();
  });
});
