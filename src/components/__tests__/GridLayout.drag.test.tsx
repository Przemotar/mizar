// @vitest-environment jsdom
//
// D1 (s829 live smoke) — mouse-dragging a pane boundary snapped to the 12/88 clamp on EVERY drag,
// in either direction, at any distance (measured: -100 px of pointer movement moved the handle
// -438 px). Keyboard arrows were exact, so the arithmetic in `pane-sizes.ts` was never the fault:
// `move()` measured its delta from the pointer-DOWN origin but applied it to the LIVE `cols` prop,
// which the previous pointermove had already advanced.
//
// The shipped splitter suite could not have caught this: it drives the handle only by keyboard,
// which applies one delta to one current value and so never exercises the accumulation. This file
// drives the POINTER, and asserts the property the user actually feels — a drag of N px moves the
// boundary by the fraction N is of the grid, NOT to a clamp.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";

vi.mock("../pane/PaneShell", () => ({
  PaneShell: ({ tab }: { tab: { tabId: string } }) => <div data-testid="pane">{tab.tabId}</div>,
}));

import { GridLayout } from "../pane/GridLayout";
import { useTabsStore } from "@/stores/tabsStore";
import { usePaneSizesStore, STORAGE_KEY } from "@/stores/paneSizesStore";
import type { Tab } from "@/stores/tabsStore";

const GRID_W = 1000;
const GRID_H = 800;

function tabs(n: number): Tab[] {
  return Array.from({ length: n }, (_, i) => ({
    tabId: `t${i}`,
    agentId: "alpha",
    label: "alpha",
    session: null,
    status: "ready" as const,
    overrides: {},
  }));
}

/** jsdom has no layout engine, so the grid's box is all zeros — give it the one the drag reads. */
function sizeGrid(container: HTMLElement) {
  const grid = container.querySelector(".lc-grid") as HTMLElement;
  grid.getBoundingClientRect = () =>
    ({ width: GRID_W, height: GRID_H, top: 0, left: 0, right: GRID_W, bottom: GRID_H, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  return grid;
}

/** Percentages the grid is currently rendering, parsed back out of the inline template. */
function cols(grid: HTMLElement): number[] {
  return grid.style.gridTemplateColumns.split(" ").map((s) => parseFloat(s));
}
function rows(grid: HTMLElement): number[] {
  return grid.style.gridTemplateRows.split(" ").map((s) => parseFloat(s));
}

/**
 * One pointer gesture, delivered the way a real mouse delivers it: many small moves, each carrying
 * its absolute position. `steps` is what turns an accumulation bug from invisible into a clamp.
 */
function drag(handle: HTMLElement, axis: "x" | "y", deltaPx: number, steps = 20) {
  const at = (px: number) => (axis === "x" ? { clientX: px, clientY: 0 } : { clientX: 0, clientY: px });
  fireEvent.pointerDown(handle, { pointerId: 1, ...at(0) });
  for (let i = 1; i <= steps; i++) {
    fireEvent.pointerMove(handle, { pointerId: 1, ...at((deltaPx * i) / steps) });
  }
  fireEvent.pointerUp(handle, { pointerId: 1, ...at(deltaPx) });
}

afterEach(cleanup);
beforeEach(() => {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable — the store degrades to session-local anyway */
  }
  usePaneSizesStore.setState({ byCount: {} });
  useTabsStore.setState({ activeTabId: "t0", soloTabId: null });
});

describe("pane boundary dragging tracks the pointer", () => {
  it("a 100 px drag on a 1000 px grid moves the boundary 10 pp, not to the clamp", () => {
    const { container } = render(<GridLayout tabs={tabs(2)} agents={[]} cliOptions={null} />);
    const grid = sizeGrid(container);
    expect(cols(grid)).toEqual([50, 50]);

    drag(container.querySelector(".lc-splitter-v") as HTMLElement, "x", 100);
    // The regression: this landed on [12, 88] / [88, 12] for ANY distance.
    expect(cols(grid)[0]).toBeCloseTo(60, 5);
    expect(cols(grid)[1]).toBeCloseTo(40, 5);
  });

  it("it is linear and symmetric: -260 px and +120 px each land where the pointer is", () => {
    const back = render(<GridLayout tabs={tabs(2)} agents={[]} cliOptions={null} />);
    const g1 = sizeGrid(back.container);
    drag(back.container.querySelector(".lc-splitter-v") as HTMLElement, "x", -260);
    expect(cols(g1)[0]).toBeCloseTo(24, 5); // 50 - 26, still clear of the 12 % floor
    cleanup();

    usePaneSizesStore.setState({ byCount: {} });
    const fwd = render(<GridLayout tabs={tabs(2)} agents={[]} cliOptions={null} />);
    const g2 = sizeGrid(fwd.container);
    drag(fwd.container.querySelector(".lc-splitter-v") as HTMLElement, "x", 120);
    expect(cols(g2)[0]).toBeCloseTo(62, 5);
  });

  it("a drag out and back returns to where it started — the delta is never accumulated", () => {
    // The accumulation bug is one-way: once the handle has run to the clamp it cannot come back.
    const { container } = render(<GridLayout tabs={tabs(2)} agents={[]} cliOptions={null} />);
    const grid = sizeGrid(container);
    const handle = container.querySelector(".lc-splitter-v") as HTMLElement;

    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 150, clientY: 0 });
    expect(cols(grid)[0]).toBeCloseTo(65, 5);
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 0, clientY: 0 });
    expect(cols(grid)[0]).toBeCloseTo(50, 5);
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: -150, clientY: 0 });
    expect(cols(grid)[0]).toBeCloseTo(35, 5);
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: -150, clientY: 0 });
    expect(cols(grid)[0]).toBeCloseTo(35, 5);
  });

  it("the clamp still holds for a drag that really does run past the floor", () => {
    // The fix must not turn the guard off: 450 px of a 1000 px grid is 45 pp from a 50/50 split.
    const { container } = render(<GridLayout tabs={tabs(2)} agents={[]} cliOptions={null} />);
    const grid = sizeGrid(container);
    drag(container.querySelector(".lc-splitter-v") as HTMLElement, "x", -450);
    expect(cols(grid)).toEqual([12, 88]);
  });

  it("the horizontal handle tracks the pointer on its own axis, and leaves the columns alone", () => {
    const { container } = render(<GridLayout tabs={tabs(4)} agents={[]} cliOptions={null} />);
    const grid = sizeGrid(container);
    expect(rows(grid)).toEqual([50, 50]);

    drag(container.querySelector(".lc-splitter-h") as HTMLElement, "y", 80); // 80/800 = 10 pp
    expect(rows(grid)[0]).toBeCloseTo(60, 5);
    expect(cols(grid)).toEqual([50, 50]);
  });

  it("a second drag starts from where the first one ended, not from the defaults", () => {
    const { container } = render(<GridLayout tabs={tabs(2)} agents={[]} cliOptions={null} />);
    const grid = sizeGrid(container);
    const handle = container.querySelector(".lc-splitter-v") as HTMLElement;
    drag(handle, "x", 100);
    expect(cols(grid)[0]).toBeCloseTo(60, 5);
    drag(handle, "x", 100);
    expect(cols(grid)[0]).toBeCloseTo(70, 5);
  });

  it("THE T254 INVARIANT holds through a drag too: no pane is remounted", () => {
    const { container } = render(<GridLayout tabs={tabs(4)} agents={[]} cliOptions={null} />);
    sizeGrid(container);
    const before = Array.from(container.querySelectorAll("[data-testid='pane']"));
    drag(container.querySelector(".lc-splitter-v") as HTMLElement, "x", 100);
    const after = Array.from(container.querySelectorAll("[data-testid='pane']"));
    expect(after).toHaveLength(4);
    after.forEach((node, i) => expect(node).toBe(before[i]));
  });
});
