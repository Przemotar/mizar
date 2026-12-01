// @vitest-environment jsdom
//
// B129 (owner 2026-10-12): the left panel lists the open sessions - minimized ones included - the
// ones waiting for him first; a click on a minimized one brings it back to its slot.
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";
import { useSessionRows } from "../sidebar/SidebarSessions";
import { SessionInbox } from "../sidebar/SessionInbox";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

afterEach(cleanup);

const tab = (id: string, extra: Partial<Tab> = {}): Tab =>
  ({ tabId: id, agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {}, ...extra }) as Tab;

describe("B129 - the panel's session rows", () => {
  // B628 (his pick 2026-11-24, Inbox; it replaces B155 review finding 7's grid order): the row that
  // waits for him leads, labelled by the same state it is sorted by; the rest keep the grid's order.
  it("the waiting row leads, the seen ones keep the grid's order", () => {
    useTabsStore.setState({ tabs: [tab("a"), tab("b", { label: "beta", agentId: "beta" }), tab("c", { label: "gamma", agentId: "gamma" })], activeTabId: "a" } as never);
    usePaneActivityStore.setState({ byTab: { c: { lastActivityTs: 1, lastEndTurnTs: 1, lastUserInputTs: 0 } }, menuOpenByTab: { c: true } } as never);
    function Probe() {
      return <SessionInbox rows={useSessionRows()} color={() => "#888"} />;
    }
    const { getAllByTestId } = render(<Probe />);
    const rows = getAllByTestId("sidebar-session-row");
    expect(rows.map((r) => r.getAttribute("data-attention"))).toEqual(["needs-you", "quiet", "quiet"]);
    // B250 B21: a quiet row now ends in its muted "idle", so only the start is compared.
    expect(rows.map((r, i) => r.textContent?.slice(2).startsWith(["gamma", "alpha", "beta"][i]!))).toEqual([true, true, true]);
  });

  it("a click on a minimized row restores and focuses it; a titled session names its agent too", () => {
    const min = tab("m", { minimized: true, sessionTitle: "Release notes" });
    useTabsStore.setState({ tabs: [tab("x"), min], activeTabId: "x" } as never);
    const { getAllByTestId, getByText } = render(
      <SessionInbox rows={[{ tab: min, state: "waiting", minimized: true }]} color={() => "#888"} />,
    );
    expect(getByText("Release notes")).toBeTruthy();
    expect(getByText("alpha")).toBeTruthy();
    fireEvent.click(getAllByTestId("sidebar-session-row")[0]!);
    const s = useTabsStore.getState();
    expect(s.activeTabId).toBe("m");
    expect(s.tabs.find((t) => t.tabId === "m")?.minimized).toBeFalsy();
  });
});
