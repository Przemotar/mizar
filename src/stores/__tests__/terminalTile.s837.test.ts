// s837 point 22 (owner, 08:13) — opening the raw terminal docks it as a grid tile NEXT TO its
// session, in one step. Before this it opened a separate OS window, and docking was a second click
// inside that window.

import { beforeEach, describe, expect, it } from "vitest";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

function sessionTab(tabId: string, sessionId: string): Tab {
  return {
    tabId,
    agentId: "agent-1",
    label: tabId,
    session: {
      session_id: sessionId,
      working_dir: "/tmp/project",
    } as Tab["session"],
    status: "ready",
    overrides: {},
  };
}

describe("openTerminalTile (s837 point 22)", () => {
  beforeEach(() => {
    useTabsStore.setState({
      tabs: [sessionTab("pane-a", "sess-a"), sessionTab("pane-b", "sess-b")],
      activeTabId: "pane-a",
    });
  });

  it("docks the terminal directly after its own session, without stealing focus", () => {
    const before = useTabsStore.getState().tabs;
    const tileId = useTabsStore.getState().openTerminalTile("sess-a", "pane-a");
    const after = useTabsStore.getState().tabs;

    expect(after.map((t) => t.tabId)).toEqual(["pane-a", tileId, "pane-b"]);
    const tile = after[1]!;
    expect(tile.kind).toBe("terminal");
    expect(tile.terminalFor).toBe("sess-a");
    // The operator keeps typing in the session he opened it from.
    expect(useTabsStore.getState().activeTabId).toBe("pane-a");
    // T254: the panes that did not move are the SAME objects — the insert does not rebuild them.
    expect(after[0]).toBe(before[0]);
    expect(after[2]).toBe(before[1]);
  });

  it("a second open focuses nothing new and adds no second tile", () => {
    const first = useTabsStore.getState().openTerminalTile("sess-a", "pane-a");
    const again = useTabsStore.getState().openTerminalTile("sess-a", "pane-a");
    expect(again).toBe(first);
    expect(useTabsStore.getState().tabs.filter((t) => t.kind === "terminal")).toHaveLength(1);
    expect(useTabsStore.getState().activeTabId).toBe("pane-a");
  });

  it("focus is opt-in", () => {
    const tileId = useTabsStore.getState().openTerminalTile("sess-b", "pane-b", { focus: true });
    expect(useTabsStore.getState().activeTabId).toBe(tileId);
  });
});
