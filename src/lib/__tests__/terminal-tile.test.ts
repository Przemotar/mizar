// @vitest-environment jsdom
//
// s836 points 3 + 11 (owner decisions 1a and "own grid slot").

import { describe, it, expect, beforeEach, vi } from "vitest";
import { fitTerminalGrid, MIN_COLS, MIN_ROWS, MAX_FONT_PX } from "@/lib/terminal-fit";
import { useTabsStore } from "@/stores/tabsStore";

describe("fitTerminalGrid (s836 point 3)", () => {
  it("derives the cell grid from the surface at a readable font", () => {
    // 120 cols * 13 * 0.6 = 936 px wide, 40 rows * 13 * 1.25 = 650 px tall.
    expect(fitTerminalGrid(936, 650, MAX_FONT_PX)).toEqual({ cols: 120, rows: 40 });
  });

  it("a wider tile means MORE columns - the font no longer shrinks to keep 200", () => {
    const narrow = fitTerminalGrid(600, 650);
    const wide = fitTerminalGrid(1400, 650);
    expect(wide.cols).toBeGreaterThan(narrow.cols);
  });

  it("never goes below what claude code can lay out", () => {
    expect(fitTerminalGrid(0, 0)).toEqual({ cols: MIN_COLS, rows: MIN_ROWS });
  });

  it("clamps at the Rust limits so a maximised 4K window cannot ask for an absurd grid", () => {
    const huge = fitTerminalGrid(100000, 100000);
    expect(huge.cols).toBeLessThanOrEqual(400);
    expect(huge.rows).toBeLessThanOrEqual(200);
  });
});

describe("the terminal TILE (s836 point 11)", () => {
  beforeEach(() => {
    useTabsStore.setState({ tabs: [], activeTabId: null, soloTabId: null });
  });

  const sessionTab = (tabId: string, sessionId: string) => ({
    tabId,
    agentId: "a1",
    label: "agent",
    session: { session_id: sessionId } as never,
    status: "ready" as const,
    overrides: {},
  });

  it("docking adds a SLOT of its own (+1 pane), not a side panel", () => {
    useTabsStore.setState({ tabs: [sessionTab("t1", "s-1")], activeTabId: "t1" });
    const before = useTabsStore.getState().tabs.length;
    useTabsStore.getState().openTerminalTile("s-1", "agent");
    const tabs = useTabsStore.getState().tabs;
    expect(tabs.length).toBe(before + 1);
    const tile = tabs.find((t) => t.kind === "terminal")!;
    expect(tile.terminalFor).toBe("s-1");
    // T254: the session tab OBJECT is untouched by the dock - same node, not a rebuilt tree.
    expect(tabs[0]).toBe(useTabsStore.getState().tabs[0]);
  });

  it("docking twice focuses the existing tile instead of opening a second one", () => {
    useTabsStore.setState({ tabs: [sessionTab("t1", "s-1")], activeTabId: "t1" });
    const first = useTabsStore.getState().openTerminalTile("s-1", "agent");
    const second = useTabsStore.getState().openTerminalTile("s-1", "agent");
    expect(second).toBe(first);
    expect(useTabsStore.getState().tabs.filter((t) => t.kind === "terminal")).toHaveLength(1);
  });

  it("closing the terminal tile leaves the session alone", () => {
    useTabsStore.setState({ tabs: [sessionTab("t1", "s-1")], activeTabId: "t1" });
    useTabsStore.getState().openTerminalTile("s-1", "agent");
    useTabsStore.getState().closeTerminalTiles("s-1");
    const tabs = useTabsStore.getState().tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0]!.session?.session_id).toBe("s-1");
  });

  it("closing the SESSION closes its terminal tile", async () => {
    useTabsStore.setState({ tabs: [sessionTab("t1", "s-1")], activeTabId: "t1" });
    useTabsStore.getState().openTerminalTile("s-1", "agent");
    await useTabsStore.getState().closeTab("t1");
    expect(useTabsStore.getState().tabs).toHaveLength(0);
  });
});

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  closeSession: async () => {},
  spawnSession: async () => ({ session_id: "x" }),
}));
