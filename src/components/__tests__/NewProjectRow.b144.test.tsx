// @vitest-environment jsdom
//
// B144 (mockup state 5): the project the Add project dialog has just added reads "new" on its row,
// and a click on the row (which opens a session, as always) takes the mark away.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { AgentSidebar } from "../sidebar/AgentSidebar";
import { useAgentsStore } from "@/stores/agentsStore";
import { useTabsStore } from "@/stores/tabsStore";
import { useNewProjectsStore } from "@/stores/newProjectsStore";
import { useInboxStore } from "@/stores/inboxStore";

beforeEach(() => {
  useInboxStore.setState((s) => ({ open: { ...s.open, projects: true } }));
  useAgentsStore.setState({
    agents: [{ id: "alpha", label: "alpha" } as never, { id: "alpha-cli", label: "alpha-cli" } as never],
    loading: false,
    error: null,
  });
  useTabsStore.setState({ tabs: [], activeTabId: null, openTab: vi.fn().mockResolvedValue(undefined) } as never);
  useNewProjectsStore.setState({ ids: ["alpha-cli"] });
});
afterEach(cleanup);

describe("the new project row (B144)", () => {
  it("is marked new until it is clicked", () => {
    render(<AgentSidebar />);
    const row = screen.getAllByTestId("project-row").find((r) => r.dataset.agentId === "alpha-cli")!;
    expect(row.className).toContain("is-new");
    expect(screen.getByTestId("project-row-new").textContent).toBe("new");
    const other = screen.getAllByTestId("project-row").find((r) => r.dataset.agentId === "alpha")!;
    expect(other.className).not.toContain("is-new");
    fireEvent.click(row);
    expect(useNewProjectsStore.getState().ids).toEqual([]);
    expect(screen.queryByTestId("project-row-new")).toBeNull();
  });
});
