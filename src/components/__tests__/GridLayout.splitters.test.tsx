// @vitest-environment jsdom
//
// T1638 / R3 (s829) — the draggable pane boundaries, at the level where they can break the app.
//
// The arithmetic is covered in `pane-sizes.test.ts`. What is tested HERE is the thing that made
// this feature risky enough to be dropped in the first place (T254/s111): the flat grid must stay
// flat. Nested resizable panels remounted the PaneShells on every layout change, and a remount
// disposes a live `xterm`, i.e. loses a running Claude Code session. So the load-bearing assertion
// below is not "the handle moves" — it is "the panes React sees did not change".

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("../pane/PaneShell", () => ({
  PaneShell: ({ tab }: { tab: { tabId: string } }) => <div data-testid="pane">{tab.tabId}</div>,
}));

import { GridLayout } from "../pane/GridLayout";
import { useTabsStore } from "@/stores/tabsStore";
import { usePaneSizesStore, STORAGE_KEY } from "@/stores/paneSizesStore";
import type { Tab } from "@/stores/tabsStore";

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

describe("pane splitters", () => {
  it("one pane has no boundary, so no handle and no inline template", () => {
    const { container } = render(<GridLayout tabs={tabs(1)} agents={[]} cliOptions={null} />);
    expect(container.querySelectorAll(".lc-splitter")).toHaveLength(0);
    expect((container.querySelector(".lc-grid") as HTMLElement).style.gridTemplateColumns).toBe("");
  });

  it("2 panes get one vertical handle at the 50 % edge; 4 panes get one of each axis", () => {
    const two = render(<GridLayout tabs={tabs(2)} agents={[]} cliOptions={null} />);
    expect(two.container.querySelectorAll(".lc-splitter-v")).toHaveLength(1);
    expect(two.container.querySelectorAll(".lc-splitter-h")).toHaveLength(0);
    expect((two.container.querySelector(".lc-splitter-v") as HTMLElement).style.left).toBe("50%");
    cleanup();

    const four = render(<GridLayout tabs={tabs(4)} agents={[]} cliOptions={null} />);
    expect(four.container.querySelectorAll(".lc-splitter-v")).toHaveLength(1);
    expect(four.container.querySelectorAll(".lc-splitter-h")).toHaveLength(1);
    cleanup();

    // 6 panes: two vertical boundaries between three columns, one horizontal between two rows.
    const six = render(<GridLayout tabs={tabs(6)} agents={[]} cliOptions={null} />);
    expect(six.container.querySelectorAll(".lc-splitter-v")).toHaveLength(2);
    expect(six.container.querySelectorAll(".lc-splitter-h")).toHaveLength(1);
  });

  // s839 obs 12 (owner): layout 3 used to default to a full-height left pane over a 60/40 split,
  // so two sessions plus a docked terminal came up 60/20/20. s841 obs 16, his correction: the
  // defect was the 60/40, not the shape - two columns of equal width, the right one split in half.
  it("layout 3 defaults to 50/50 columns with the right column split, one handle per boundary", () => {
    const { container } = render(<GridLayout tabs={tabs(3)} agents={[]} cliOptions={null} />);
    const grid = container.querySelector(".lc-grid") as HTMLElement;
    expect(grid.style.gridTemplateColumns).toBe("50fr 50fr");
    expect(grid.style.gridTemplateRows).toBe("50fr 50fr");
    expect(container.querySelectorAll(".lc-splitter-v")).toHaveLength(1);
    // The row boundary exists only inside the right column, and the handle starts there.
    const rowHandles = container.querySelectorAll(".lc-splitter-h");
    expect(rowHandles).toHaveLength(1);
    expect((rowHandles[0] as HTMLElement).style.left).toBe("50%");
  });

  it("the keyboard moves a boundary, and the template follows", () => {
    // Fifteen overlays in this app have no keyboard path at all; this one does, and Home resets.
    const { container } = render(<GridLayout tabs={tabs(2)} agents={[]} cliOptions={null} />);
    const grid = container.querySelector(".lc-grid") as HTMLElement;
    const handle = container.querySelector(".lc-splitter-v") as HTMLElement;
    expect(grid.style.gridTemplateColumns).toBe("50fr 50fr");

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(grid.style.gridTemplateColumns).toBe("52fr 48fr");
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(grid.style.gridTemplateColumns).toBe("54fr 46fr");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(grid.style.gridTemplateColumns).toBe("52fr 48fr");

    fireEvent.keyDown(handle, { key: "Home" });
    expect(grid.style.gridTemplateColumns).toBe("50fr 50fr");
  });

  it("the handle is a real control: role, orientation, accessible name, focusable", () => {
    render(<GridLayout tabs={tabs(2)} agents={[]} cliOptions={null} />);
    const sep = screen.getByRole("separator");
    expect(sep.getAttribute("aria-orientation")).toBe("vertical");
    expect(sep.getAttribute("aria-label")).toMatch(/Resize the boundary/);
    expect(sep.getAttribute("tabindex")).toBe("0");
  });

  it("THE T254 INVARIANT: resizing does not remount a pane", () => {
    // The whole reason drag handles were removed in s111. If the PaneShell elements are not the
    // SAME DOM nodes after a resize, React rebuilt them — and in the real app that disposes the
    // xterm inside, losing a running session.
    const { container } = render(<GridLayout tabs={tabs(4)} agents={[]} cliOptions={null} />);
    const before = Array.from(container.querySelectorAll("[data-testid='pane']"));
    fireEvent.keyDown(container.querySelector(".lc-splitter-v") as HTMLElement, { key: "ArrowRight" });
    fireEvent.keyDown(container.querySelector(".lc-splitter-h") as HTMLElement, { key: "ArrowDown" });
    const after = Array.from(container.querySelectorAll("[data-testid='pane']"));
    expect(after).toHaveLength(4);
    after.forEach((node, i) => expect(node).toBe(before[i]));
  });

  it("SOLO hides the handles — a maximised pane has no boundary to drag", () => {
    // Otherwise invisible hit-targets would sit across a full-screen session.
    useTabsStore.setState({ activeTabId: "t0", soloTabId: "t1" });
    const { container } = render(<GridLayout tabs={tabs(4)} agents={[]} cliOptions={null} />);
    expect(container.querySelector(".lc-grid-solo")).toBeTruthy();
    expect(container.querySelectorAll(".lc-splitter")).toHaveLength(0);
    // …and no inline template competes with the solo CSS.
    expect((container.querySelector(".lc-grid") as HTMLElement).style.gridTemplateColumns).toBe("");
  });

  it("a size is remembered per PANE COUNT, so closing a session does not reset the layout", () => {
    const four = render(<GridLayout tabs={tabs(4)} agents={[]} cliOptions={null} />);
    fireEvent.keyDown(four.container.querySelector(".lc-splitter-v") as HTMLElement, { key: "ArrowRight" });
    expect((four.container.querySelector(".lc-grid") as HTMLElement).style.gridTemplateColumns).toBe("52fr 48fr");
    cleanup();

    // A different layout is untouched…
    const two = render(<GridLayout tabs={tabs(2)} agents={[]} cliOptions={null} />);
    expect((two.container.querySelector(".lc-grid") as HTMLElement).style.gridTemplateColumns).toBe("50fr 50fr");
    cleanup();

    // …and coming back to four panes restores what the user set.
    const again = render(<GridLayout tabs={tabs(4)} agents={[]} cliOptions={null} />);
    expect((again.container.querySelector(".lc-grid") as HTMLElement).style.gridTemplateColumns).toBe("52fr 48fr");
  });
});
