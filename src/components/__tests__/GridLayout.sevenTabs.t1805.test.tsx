// @vitest-environment jsdom
//
// T1805 (owner, s848 23:20): "opening a seventh tab made every other tab disappear".
//
// Reproduced through the same state path the UI uses: sessions are opened with `openTab`, the 7th
// slot arrives through a path that never consulted the 6-tab cap (a docked raw-terminal tile,
// `openTerminalTile`; also two `openTab` calls racing past the cap check), and the grid is rendered
// from the store's own tab list. The grid used to answer "more than 6" by replacing EVERY pane with
// a notice, which unmounts every PaneShell - and an unmount disposes the live xterm of each session.
//
// The regression contract: any pane count renders every pane, and going from 6 to 7 or 8 remounts
// none of the panes that were already on screen.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { useEffect } from "react";
import { render, screen, cleanup, act } from "@testing-library/react";

const mounts: Record<string, number> = {};
function countMount(id: string) {
  mounts[id] = (mounts[id] ?? 0) + 1;
}

vi.mock("../pane/PaneShell", () => ({
  PaneShell: ({ tab }: { tab: { tabId: string } }) => {
    useEffect(() => countMount(tab.tabId), [tab.tabId]);
    return <div data-testid="pane" data-tab={tab.tabId} />;
  },
}));
vi.mock("../terminal/TerminalTile", () => ({
  TerminalTile: ({ tab }: { tab: { tabId: string } }) => {
    useEffect(() => countMount(tab.tabId), [tab.tabId]);
    return <div data-testid="pane" data-tab={tab.tabId} />;
  },
}));

let seq = 0;
const spawnSession = vi.fn(async () => ({
  session_id: `s${++seq}`,
  agent_id: "alpha",
  working_dir: "/repo",
  spawned_at: "2026-09-22T21:00:00Z",
}));
vi.mock("@/lib/tauri", () => ({
  spawnSession: () => spawnSession(),
  closeSession: vi.fn(async () => undefined),
}));
vi.mock("@/lib/agent-extras", () => ({ readAgentExtras: async () => [] }));

import { GridLayout } from "../pane/GridLayout";
import { useTabsStore } from "@/stores/tabsStore";

function Grid() {
  const tabs = useTabsStore((s) => s.tabs);
  return <GridLayout tabs={tabs} agents={[]} cliOptions={null} />;
}

beforeEach(() => {
  window.localStorage.clear();
  seq = 0;
  for (const k of Object.keys(mounts)) delete mounts[k];
  useTabsStore.setState({ tabs: [], activeTabId: null, soloTabId: null });
});
afterEach(cleanup);

async function openSessions(n: number) {
  for (let i = 0; i < n; i++) {
    await act(() => useTabsStore.getState().openTab("alpha", `alpha-${i}`));
  }
}

describe("T1805 - a 7th tab never wipes the grid", () => {
  it("6 sessions + a docked terminal tile: all 7 panes stay mounted, none remounted", async () => {
    render(<Grid />);
    await openSessions(6);
    expect(screen.getAllByTestId("pane")).toHaveLength(6);
    const sid = useTabsStore.getState().tabs[0]!.session!.session_id;
    act(() => {
      useTabsStore.getState().openTerminalTile(sid, "terminal");
    });
    expect(useTabsStore.getState().tabs).toHaveLength(7);
    expect(screen.getAllByTestId("pane")).toHaveLength(7);
    expect(screen.queryByText(/Limit of 6 panes/)).toBeNull();
    // Every pane mounted exactly once: the 7th did not tear down and rebuild the other six.
    expect(Object.values(mounts).every((n) => n === 1)).toBe(true);
    expect(Object.keys(mounts)).toHaveLength(7);
  });

  it("8 open sessions render 8 panes on a 4x2 grid", async () => {
    const { container } = render(<Grid />);
    await openSessions(8);
    expect(useTabsStore.getState().tabs).toHaveLength(8);
    expect(screen.getAllByTestId("pane")).toHaveLength(8);
    const grid = container.querySelector(".lc-grid") as HTMLElement;
    expect(grid.style.gridTemplateColumns).toBe("25fr 25fr 25fr 25fr");
    expect(grid.style.gridTemplateRows).toBe("50fr 50fr");
    expect(Object.values(mounts).every((n) => n === 1)).toBe(true);
  });

  it("two openTab calls racing at the cap cannot overshoot it", async () => {
    const limit = useTabsStore.getState().tabsLimit;
    await openSessions(limit - 1);
    const a = useTabsStore.getState().openTab("alpha", "race-a");
    const b = useTabsStore.getState().openTab("alpha", "race-b");
    const results = await Promise.allSettled([a, b]);
    expect(useTabsStore.getState().tabs).toHaveLength(limit);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
  });
});
