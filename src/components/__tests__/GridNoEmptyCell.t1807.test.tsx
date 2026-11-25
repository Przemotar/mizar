// @vitest-environment jsdom
//
// T1807 (owner s848 23:42): "one should be full height, so there is no empty field". 5 panes in the
// 3x2 grid and 7 in the 4x2 grid left an empty cell. Now the first pane(s) take the full height
// (two-row grids) or the last pane takes the rest of its row (taller grids).

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("../pane/PaneShell", () => ({
  PaneShell: ({ tab, span }: { tab: { tabId: string }; span?: { rows?: number; cols?: number } }) => (
    <div data-testid="pane" data-span-rows={span?.rows} data-span-cols={span?.cols}>
      {tab.tabId}
    </div>
  ),
}));

import { GridLayout } from "../pane/GridLayout";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { fillSpans, defaultSizes } from "@/lib/pane-sizes";

function tabs(n: number): Tab[] {
  return Array.from({ length: n }, (_, i) => ({ tabId: `t${i}`, agentId: "a", label: "a", session: null, status: "ready" as const, overrides: {} }));
}

/** CSS grid auto-placement (row-major, sparse) of `count` items with the given spans: cells left empty. */
function emptyCells(count: number): number {
  const { cols, rows } = defaultSizes(count);
  const C = cols.length;
  const R = rows.length;
  const spans = fillSpans(count, C, R);
  const grid: boolean[][] = Array.from({ length: R }, () => Array(C).fill(false));
  let cursor = 0;
  for (let slot = 1; slot <= count; slot++) {
    const sr = spans[slot]?.rows ?? 1;
    const sc = spans[slot]?.cols ?? 1;
    for (let pos = cursor; ; pos++) {
      const r = Math.floor(pos / C);
      const c = pos % C;
      if (r + sr > R) throw new Error(`slot ${slot} overflows the grid`);
      if (c + sc > C) continue;
      let free = true;
      for (let i = 0; i < sr; i++) for (let j = 0; j < sc; j++) if (grid[r + i]![c + j]) free = false;
      if (!free) continue;
      for (let i = 0; i < sr; i++) for (let j = 0; j < sc; j++) grid[r + i]![c + j] = true;
      cursor = pos;
      break;
    }
  }
  return grid.flat().filter((x) => !x).length;
}

afterEach(cleanup);

describe("T1807 - no empty grid cell", () => {
  it.each([5, 7, 10, 11, 14])("%i panes fill the grid", (n) => {
    expect(emptyCells(n)).toBe(0);
  });

  it("5 panes: the first takes the full height, no filler slot is drawn", () => {
    useTabsStore.setState({ activeTabId: "t0" });
    const { container } = render(<GridLayout tabs={tabs(5)} agents={[]} cliOptions={null} />);
    expect(container.querySelector(".lc-empty-slot")).toBeNull();
    expect(screen.getAllByTestId("pane")[0]!.getAttribute("data-span-rows")).toBe("2");
  });

  it("solo mode spans nothing (the one pane fills the window)", () => {
    useTabsStore.setState({ activeTabId: "t0", soloTabId: "t0" });
    render(<GridLayout tabs={tabs(7)} agents={[]} cliOptions={null} />);
    expect(screen.getAllByTestId("pane").every((p) => !p.getAttribute("data-span-rows"))).toBe(true);
    useTabsStore.setState({ soloTabId: null });
  });
});
