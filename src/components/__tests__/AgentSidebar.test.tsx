// @vitest-environment jsdom
//
// Covers AgentSidebar's core render — the agent list in agents mode (the launch
// surface). Broad tauri mocks satisfy the several mount effects (worktree scan, etc.);
// agents come from the store. Focused on the list render, not the spawn/worktree flows.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { AgentSidebar } from "../sidebar/AgentSidebar";
import { useAgentsStore } from "@/stores/agentsStore";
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
});
afterEach(cleanup);

describe("AgentSidebar (launch sidebar render — T630 coverage)", () => {
  it("lists the configured agents in agents mode", () => {
    render(<AgentSidebar onOpenFile={vi.fn()} />);
    expect(screen.getByText("Alpha Two")).toBeTruthy();
    expect(screen.getByText("Repo")).toBeTruthy();
  });
});

// B155 (A4, owner 2026-10-13): Projects takes the rest of the panel and scrolls (CSS); Recent keeps
// three rows. The T1767 / T1885 divider that capped the list is gone with that layout (there is no
// free height left for it to hand out). What the panel draws now:
describe("B155 - the Projects section", () => {
  it("no open counts on the rows, no dashed add rows; the header has Project settings and +", () => {
    useTabsStore.setState({ tabs: [{ tabId: "t1", agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {} }] as never, activeTabId: "t1" });
    render(<AgentSidebar onOpenFile={vi.fn()} />);
    const rows = screen.getAllByTestId("project-row");
    expect(rows.map((r) => r.textContent)).toEqual(["Alpha Two", "Repo"]);
    expect(rows[0]!.className).toContain("is-open");
    expect(document.querySelectorAll(".lc-sidebar-add")).toHaveLength(0);
    expect(screen.getByTestId("project-settings-button")).toBeTruthy();
    expect(screen.queryByText("Add project…")).toBeNull();
    fireEvent.click(screen.getByTestId("projects-add"));
    expect(screen.getByTestId("projects-add-popover").textContent).toMatch(/Add project…folder or GitHub.*New empty project.*New sessions/);
  });

  it("the open count appears from 10 of 12; at the limit the rows that start sessions are disabled and say why", () => {
    const tabs = Array.from({ length: 12 }, (_, i) => ({ tabId: `t${i}`, agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {} }));
    useTabsStore.setState({ tabs: tabs.slice(0, 9) as never, activeTabId: "t0", tabsLimit: 12 } as never);
    const { unmount } = render(<AgentSidebar onOpenFile={vi.fn()} />);
    expect(screen.queryByTestId("open-count")).toBeNull();
    unmount();
    useTabsStore.setState({ tabs: tabs.slice(0, 10) as never });
    const second = render(<AgentSidebar onOpenFile={vi.fn()} />);
    expect(screen.getByTestId("open-count").textContent).toBe("10/12");
    second.unmount();
    useTabsStore.setState({ tabs: tabs as never });
    render(<AgentSidebar onOpenFile={vi.fn()} />);
    const row = screen.getAllByTestId("project-row")[1]!;
    expect((row as HTMLButtonElement).disabled).toBe(true);
    expect(row.getAttribute("title")).toMatch(/12 sessions are open/);
  });
});
