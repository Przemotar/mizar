// @vitest-environment jsdom
// The left panel's floor: the projects, folded until the user opens them (B911), and how many sessions the window still takes.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { AgentSidebar } from "../sidebar/AgentSidebar";
import { useAgentsStore } from "@/stores/agentsStore";
import { useInboxStore } from "@/stores/inboxStore";
import { useTabsStore } from "@/stores/tabsStore";

beforeEach(() => {
  useAgentsStore.setState({
    agents: [
      { id: "alpha", label: "Alpha Two" } as never,
      { id: "repo", label: "Repo" } as never,
    ],
    loading: false,
    error: null,
  });
  useTabsStore.setState({ tabs: [], activeTabId: null });
  useInboxStore.setState((s) => ({ open: { ...s.open, projects: true } }));
});
afterEach(cleanup);

describe("the projects", () => {
  it("stand folded with their number, open by a click, and stay as the user left them", () => {
    window.localStorage.clear();
    useInboxStore.setState((s) => ({ open: { ...s.open, projects: false } }));
    render(<AgentSidebar />);
    const fold = screen.getByTestId("projects-fold");
    expect(fold.textContent).toBe("Projects2");
    expect(screen.queryAllByTestId("project-row")).toHaveLength(0);
    fireEvent.click(fold);
    expect(screen.getAllByTestId("project-row").map((r) => r.textContent)).toEqual(["Alpha Two", "Repo"]);
    expect(window.localStorage.getItem("lc.projectsOpen")).toBe("true");
  });
});

describe("B155 - the Projects section", () => {
  it("no open counts on the rows, no dashed add rows; the header has Project settings and +", () => {
    useTabsStore.setState({ tabs: [{ tabId: "t1", agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {} }] as never, activeTabId: "t1" });
    render(<AgentSidebar />);
    const rows = screen.getAllByTestId("project-row");
    expect(rows.map((r) => r.textContent)).toEqual(["Alpha Two", "Repo"]);
    expect(rows[0]!.className).toContain("is-open");
    expect(screen.getByTestId("project-settings-button")).toBeTruthy();
    expect(screen.queryByText("Add project…")).toBeNull();
    fireEvent.click(screen.getByTestId("projects-add"));
    expect(screen.getByTestId("projects-add-popover").textContent).toMatch(/Add project…folder or GitHub.*New empty project.*New sessions/);
  });

  it("the open count appears from 10 of 12; at the limit the rows that start sessions are disabled and say why", () => {
    const tabs = Array.from({ length: 12 }, (_, i) => ({ tabId: `t${i}`, agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {} }));
    useTabsStore.setState({ tabs: tabs.slice(0, 9) as never, activeTabId: "t0", tabsLimit: 12 } as never);
    const { unmount } = render(<AgentSidebar />);
    expect(screen.queryByTestId("open-count")).toBeNull();
    unmount();
    useTabsStore.setState({ tabs: tabs.slice(0, 10) as never });
    const second = render(<AgentSidebar />);
    expect(screen.getByTestId("open-count").textContent).toBe("10 of 12 sessions open");
    second.unmount();
    useTabsStore.setState({ tabs: tabs as never });
    render(<AgentSidebar />);
    const row = screen.getAllByTestId("project-row")[1]!;
    expect((row as HTMLButtonElement).disabled).toBe(true);
    expect(row.getAttribute("title")).toMatch(/12 sessions are open/);
  });
});
