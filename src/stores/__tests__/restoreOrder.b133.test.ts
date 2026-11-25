// B133 (owner 2026-10-12: "a new or un-minimized session lands in some random place on the grid";
// the maintainer's pick: "at the end, the rest stays"). A restored pane takes the last slot - the panes he can see
// keep theirs - and it is the pane that flashes once. FAILS BEFORE: it returned to its old index and
// every pane after it moved one slot.
import { describe, it, expect, beforeEach } from "vitest";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

const tab = (id: string, minimized = false): Tab =>
  ({ tabId: id, agentId: id, label: id, session: null, status: "ready", overrides: {}, ...(minimized ? { minimized } : {}) }) as Tab;
const visible = () => useTabsStore.getState().tabs.filter((t) => !t.minimized).map((t) => t.tabId);

describe("B133 - a restored pane takes the last slot", () => {
  beforeEach(() => useTabsStore.setState({ tabs: [tab("a", true), tab("b"), tab("c"), tab("d")], activeTabId: "b", arrivedTabId: null } as never));

  it("the visible panes keep their order; the restored one is last, active and arrived", () => {
    expect(visible()).toEqual(["b", "c", "d"]);
    useTabsStore.getState().restoreTab("a");
    expect(visible()).toEqual(["b", "c", "d", "a"]);
    expect(useTabsStore.getState().activeTabId).toBe("a");
    expect(useTabsStore.getState().arrivedTabId).toBe("a");
    useTabsStore.getState().clearArrived("a");
    expect(useTabsStore.getState().arrivedTabId).toBeNull();
  });

  it("restoring a pane that is not minimized only focuses it - nothing moves", () => {
    useTabsStore.getState().restoreTab("c");
    expect(visible()).toEqual(["b", "c", "d"]);
    expect(useTabsStore.getState().activeTabId).toBe("c");
  });
});
