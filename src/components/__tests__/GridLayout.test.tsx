// @vitest-environment jsdom
//
// Covers GridLayout's layout logic — the multi-pane grid the 4-6 pane non-stop
// workflow lives in: grid-class per pane count, 5 panes with no empty cell (T1807), and
// counts past 6 (T1805). PaneShell is mocked to a stub (the real one mounts stores +
// tauri); this test asserts the grid scaffolding, not pane internals.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("../pane/PaneShell", () => ({
  PaneShell: ({ tab }: { tab: { tabId: string } }) => <div data-testid="pane">{tab.tabId}</div>,
}));

import { GridLayout } from "../pane/GridLayout";
import { useTabsStore } from "@/stores/tabsStore";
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

describe("GridLayout (multi-pane grid — T630 coverage)", () => {
  it("renders nothing with zero panes", () => {
    useTabsStore.setState({ activeTabId: null });
    const { container } = render(<GridLayout tabs={[]} agents={[]} cliOptions={null} />);
    expect(container.firstChild).toBeNull();
  });

  it("uses the per-count grid class and renders one pane per tab (4 panes)", () => {
    useTabsStore.setState({ activeTabId: "t0" });
    const { container } = render(<GridLayout tabs={tabs(4)} agents={[]} cliOptions={null} />);
    expect(container.querySelector(".lc-grid-4")).toBeTruthy();
    expect(screen.getAllByTestId("pane")).toHaveLength(4);
  });

  it("draws no filler slot at 5 panes - T1807 spans the gap instead", () => {
    useTabsStore.setState({ activeTabId: "t0" });
    const { container } = render(<GridLayout tabs={tabs(5)} agents={[]} cliOptions={null} />);
    expect(screen.getAllByTestId("pane")).toHaveLength(5);
    expect(container.querySelector(".lc-empty-slot")).toBeNull();
  });

  // T1805 (s848): past 6 panes the grid used to be swapped for a notice, which unmounted every
  // live pane (the owner's "all other tabs vanished"). Now it keeps rendering every pane.
  it("keeps every pane mounted past 6 panes (no overflow notice)", () => {
    useTabsStore.setState({ activeTabId: "t0" });
    render(<GridLayout tabs={tabs(7)} agents={[]} cliOptions={null} />);
    expect(screen.queryByText(/Limit of 6 panes/)).toBeNull();
    expect(screen.getAllByTestId("pane")).toHaveLength(7);
  });
});
