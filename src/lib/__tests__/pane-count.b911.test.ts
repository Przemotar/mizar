// B911: the number of panes changes only when the user asks for one, and no session starts or ends by it.
import { beforeEach, describe, expect, it } from "vitest";
import { countOf, panesShown, planCount, showPanes } from "@/lib/pane-count";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

const tab = (tabId: string, minimized = false) => ({ tabId, agentId: "a", label: "a", session: null, status: "ready", overrides: {}, minimized }) as Tab;
const on = () => useTabsStore.getState().tabs.filter((t) => !t.minimized).map((t) => t.tabId);

describe("how many panes", () => {
  beforeEach(() => useTabsStore.setState({ tabs: [tab("1"), tab("2"), tab("3"), tab("4", true)], activeTabId: "2", soloTabId: null } as never));

  it("the button is the smallest grid that holds them", () => {
    expect([0, 1, 2, 3, 5, 7, 12].map(countOf)).toEqual([0, 1, 2, 4, 6, 8, 8]);
  });

  it("off goes what was looked at longest ago, never the pane in use; back comes the last one looked at", () => {
    const looked = (id: string) => ({ "1": 30, "2": 0, "3": 10, "4": 5 })[id]!;
    expect(planCount(useTabsStore.getState(), 2, looked)).toEqual({ off: ["3"], on: [] });
    expect(planCount(useTabsStore.getState(), 6, looked)).toEqual({ off: [], on: ["4"] });
  });

  it("one pane fills the window and the others wait behind it; a number brings the grid back", () => {
    showPanes(1);
    expect([useTabsStore.getState().soloTabId, panesShown(useTabsStore.getState())]).toEqual(["2", 1]);
    showPanes(4);
    expect(useTabsStore.getState().soloTabId).toBeNull();
    expect(on().sort()).toEqual(["1", "2", "3", "4"]);
    expect(useTabsStore.getState().activeTabId).toBe("2");
    expect(useTabsStore.getState().tabs).toHaveLength(4);
  });
});
