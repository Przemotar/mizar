// @vitest-environment jsdom
//
// T1828 (owner s849) — minimize a pane to the dock. The owner's words: minimize the sessions he
// knows run long, "but they should still show somewhere whether they are waiting for me or still
// working". Acceptance:
//   · minimize → the grid lays out N-1 panes and the pane's node is the SAME object (not
//     remounted: the T254 invariant — a remount disposes a live session's terminal);
//   · restore → back in its slot;
//   · a minimized pane that starts waiting → its chip AND the attention chip show it.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, act } from "@testing-library/react";
import { useEffect } from "react";

let mounts = 0;
vi.mock("../pane/PaneShell", () => ({
  PaneShell: ({ tab, slot }: { tab: { tabId: string; minimized?: boolean }; slot?: number }) => {
    useEffect(() => {
      mounts++;
    }, []);
    return (
      <div
        data-testid="pane"
        data-tab={tab.tabId}
        data-slot={slot}
        data-minimized={tab.minimized ? "1" : undefined}
      />
    );
  },
}));

import { GridLayout } from "../pane/GridLayout";
import { PaneDock } from "../pane/PaneDock";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { usePaneWarmthStore } from "@/stores/paneWarmthStore";
import { usePaneSizesStore } from "@/stores/paneSizesStore";
import { waitingTabs } from "@/lib/attention";
import { dockChipState } from "@/lib/pane-dock";

function session(i: number): Tab {
  return {
    tabId: `s${i}`,
    agentId: `agent${i}`,
    label: `agent${i}`,
    status: "ready",
    overrides: {},
    session: { session_id: `sess-${i}`, agent_id: `agent${i}`, working_dir: "/tmp", spawned_at: "" } as never,
  };
}

function Harness() {
  const tabs = useTabsStore((s) => s.tabs);
  return (
    <>
      <GridLayout tabs={tabs} agents={[]} cliOptions={null} />
      <PaneDock />
    </>
  );
}

beforeEach(() => {
  mounts = 0;
  window.localStorage.clear();
  usePaneSizesStore.setState({ byCount: {} });
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
  useTabsStore.setState({
    tabs: [session(1), session(2), session(3)],
    activeTabId: "s2",
    soloTabId: null,
    // B129: the dock strip is for a HIDDEN left panel (an open one lists the minimized sessions).
    sidebarCollapsed: true,
  });
});
afterEach(cleanup);

describe("T1828 minimize a pane to the dock", () => {
  it("minimize: N-1 panes in the layout, the SAME node parked, focus moves on; restore: the last slot", () => {
    const { container } = render(<Harness />);
    const grid = () => container.querySelector(".lc-grid") as HTMLElement;
    const node = container.querySelector('[data-tab="s2"]');
    expect(grid().className).toMatch(/lc-grid-3\b/);
    expect(node?.getAttribute("data-slot")).toBe("2");
    expect(mounts).toBe(3);

    act(() => useTabsStore.getState().minimizeTab("s2"));
    expect(grid().className).toMatch(/lc-grid-2\b/);
    expect(container.querySelector('[data-tab="s2"]')).toBe(node); // not remounted
    expect(node?.getAttribute("data-minimized")).toBe("1");
    expect(node?.hasAttribute("data-slot")).toBe(false);
    expect(container.querySelector('[data-tab="s3"]')?.getAttribute("data-slot")).toBe("2");
    expect(useTabsStore.getState().activeTabId).toBe("s1");
    expect(container.querySelectorAll("[data-testid=dock-chip]")).toHaveLength(1);

    // Click the chip: restored and focused. B133 (owner 2026-10-12, "at the end, the rest stays"):
    // it takes the LAST slot - s3 keeps slot 2 - instead of pushing the panes after its old place.
    fireEvent.click(container.querySelector("[data-testid=dock-chip] .lc-dock-chip-main")!);
    expect(grid().className).toMatch(/lc-grid-3\b/);
    expect(container.querySelector('[data-tab="s2"]')).toBe(node);
    expect(node?.getAttribute("data-slot")).toBe("3");
    expect(container.querySelector('[data-tab="s3"]')?.getAttribute("data-slot")).toBe("2");
    expect(useTabsStore.getState().activeTabId).toBe("s2");
    expect(container.querySelector("[data-testid=pane-dock]")).toBeNull();
    expect(mounts).toBe(3); // nothing ever remounted
  });

  it("a minimized pane that starts waiting shows it on its chip AND in the attention chip's list", () => {
    const { container } = render(<Harness />);
    act(() => useTabsStore.getState().minimizeTab("s3"));
    const chip = () => container.querySelector('[data-dock-tab="s3"]') as HTMLElement;
    const t = Date.now();
    // A turn running…
    act(() =>
      usePaneActivityStore.setState({
        byTab: { s3: { lastActivityTs: t, lastEndTurnTs: t - 5000, lastUserInputTs: t - 6000 } },
      }),
    );
    expect(chip().getAttribute("data-state")).toBe("working");
    // B713: a running turn's clock is said once too ("working 5s", not "working 5s 5s")
    const workTip = (chip().querySelector(".lc-dock-chip-main") as HTMLElement).getAttribute("title") ?? "";
    expect(workTip.split("\n")[1]).toMatch(/^working [0-9:]+s?$/);
    // …then finished, after his last input: the ball is in his court.
    act(() =>
      usePaneActivityStore.setState({
        byTab: { s3: { lastActivityTs: t - 2000, lastEndTurnTs: t - 2000, lastUserInputTs: t - 6000 } },
      }),
    );
    expect(chip().getAttribute("data-state")).toBe("waiting");
    expect(chip().className).toMatch(/is-waiting/);
    // B217 review: the header's words ("your turn · 2s"), not "Waiting for you"
    expect(chip().textContent).toMatch(/your turn/);
    // B713: the tooltip says the age once ("your turn · 2s", not "your turn · 2s 2s")
    const tip = (chip().querySelector(".lc-dock-chip-main") as HTMLElement).getAttribute("title") ?? "";
    const stateLine = tip.split("\n")[1];
    expect(stateLine).toMatch(/^your turn · \d+s$/);
    const st = useTabsStore.getState();
    expect(waitingTabs(st.tabs, usePaneActivityStore.getState().byTab, st.activeTabId).map((w) => w.tabId)).toEqual([
      "s3",
    ]);
    // An open question menu is "waiting" too, and it never moves his layout.
    act(() => usePaneActivityStore.getState().setMenuOpen("s3", true));
    expect(chip().getAttribute("data-state")).toBe("waiting");
    expect(useTabsStore.getState().tabs.find((x) => x.tabId === "s3")?.minimized).toBe(true);
    // B217 review: the chip is emphasised exactly when its pane draws warm
    expect(chip().hasAttribute("data-warm")).toBe(false);
    act(() => usePaneWarmthStore.getState().setLevel("s3", 0.6));
    expect(chip().getAttribute("data-warm")).toBe("1");
    act(() => usePaneWarmthStore.getState().clear("s3"));
  });

  it("minimizing the solo pane ends solo; the minimized flag rides the recovery snapshot", () => {
    useTabsStore.getState().toggleSolo("s1");
    useTabsStore.getState().minimizeTab("s1");
    expect(useTabsStore.getState().soloTabId).toBeNull();
    const snap = useTabsStore.getState().readRecoverySnapshot();
    expect(snap.find((x) => x.agentId === "agent1")?.minimized).toBe(true);
    expect(snap.find((x) => x.agentId === "agent2")).not.toHaveProperty("minimized");
  });

  it("B4: a chip shows only agent + state; the session title lives in the tooltip; close still works", () => {
    useTabsStore.setState({
      tabs: [{ ...session(1), sessionTitle: "Refactor the settings loader" }, session(2), session(3)],
    });
    const { container } = render(<Harness />);
    act(() => useTabsStore.getState().minimizeTab("s1"));
    const chip = container.querySelector('[data-dock-tab="s1"]') as HTMLElement;
    const main = chip.querySelector(".lc-dock-chip-main") as HTMLElement;
    expect(chip.querySelector(".lc-dock-chip-agent")?.textContent).toBe("agent1");
    // B217 review: the chip says what its header says - B250 B21: a ready pane's quiet "idle"
    expect(chip.querySelector(".lc-dock-chip-state")?.textContent).toBe("idle");
    expect(chip.textContent).not.toMatch(/Refactor the settings loader/);
    expect(main.getAttribute("title")).toMatch(/Refactor the settings loader/);
    expect(main.getAttribute("title")).toMatch(/idle/);
    // Close: the ✕ still goes through the close guard to the store's closeTab (an idle pane needs
    // no confirm).
    const closeTab = vi.fn(async () => {});
    useTabsStore.setState({ closeTab } as never);
    fireEvent.click(chip.querySelector(".lc-dock-chip-close")!);
    expect(closeTab).toHaveBeenCalledWith("s1");
  });

  // B129 (owner 2026-10-12: "maybe put the minimized sessions on the side"): with the left panel
  // open, the panel lists them, so the strip under the grid does not repeat them.
  it("B129: no dock strip while the left panel is open", () => {
    useTabsStore.setState({ sidebarCollapsed: false, tabs: [session(1), { ...session(2), minimized: true }] } as never);
    const { queryByTestId } = render(<PaneDock />);
    expect(queryByTestId("pane-dock")).toBeNull();
  });

  it("chip state priority and the elapsed format", () => {
    const busy = { lastActivityTs: 100, lastEndTurnTs: 50, lastUserInputTs: 40 };
    expect(dockChipState({ status: "ready" }, busy, false, true, 200)).toBe("limit");
    expect(dockChipState({ status: "ended" }, busy, true, true, 200)).toBe("ended");
    expect(dockChipState({ status: "spawning" }, undefined, false, false, 0)).toBe("starting");
    expect(dockChipState({ status: "ready" }, undefined, false, false, 0)).toBe("ready");
  });
});
