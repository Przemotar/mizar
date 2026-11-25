// @vitest-environment jsdom
//
// B231 (owner 2026-10-18: Full window had a visible delay with nine panes): a parked pane (a solo
// sibling) keeps the size it had in the grid, so going solo resizes nothing but the solo pane and
// no message list measures its rows again. GridLayout hands the size over as --park-w / --park-h.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";

vi.mock("../pane/PaneShell", () => ({
  PaneShell: ({ tab, isSolo }: { tab: { tabId: string }; isSolo: boolean }) => (
    <div data-pane-tab={tab.tabId} data-solo={isSolo ? "1" : undefined}>{tab.tabId}</div>
  ),
}));

import { GridLayout } from "../pane/GridLayout";
import { useTabsStore } from "@/stores/tabsStore";
import type { Tab } from "@/stores/tabsStore";

const tabs: Tab[] = Array.from({ length: 3 }, (_, i) => ({ tabId: `t${i}`, agentId: "alpha", label: "alpha", session: null, status: "ready" as const, overrides: {} }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("B231: parked panes keep their grid size", () => {
  it("a solo sibling gets the width and height it had in the grid", () => {
    // jsdom lays nothing out: each pane reads as 588 x 365, as in a 3 x 3 grid at 2048 px
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(588);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(365);
    useTabsStore.setState({ activeTabId: "t0", soloTabId: null } as never);
    const { container, rerender } = render(<GridLayout tabs={tabs} agents={[]} cliOptions={null} />);
    act(() => useTabsStore.setState({ soloTabId: "t0" } as never));
    rerender(<GridLayout tabs={tabs} agents={[]} cliOptions={null} />);
    const sib = container.querySelector<HTMLElement>("[data-pane-tab='t1']")!;
    expect(container.querySelector(".lc-grid-solo")).toBeTruthy();
    expect(sib.style.getPropertyValue("--park-w")).toBe("588px");
    expect(sib.style.getPropertyValue("--park-h")).toBe("365px");
  });
});
