// @vitest-environment jsdom
//
// B152 (owner 2026-10-13: "right-click a project on the left, choose Delete to take it off the
// list"): removal lived only inside Project settings. The row's own menu now offers it - after the
// same confirmation, which says the folder on disk stays.
//
// FAILS BEFORE: a right-click on a project row opened nothing.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const invoke = vi.fn().mockResolvedValue([]);
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { AgentSidebar } from "../sidebar/AgentSidebar";
import { useAgentsStore } from "@/stores/agentsStore";
import { useTabsStore } from "@/stores/tabsStore";
import { useConfirmStore } from "@/stores/confirmStore";
import { useInboxStore } from "@/stores/inboxStore";

beforeEach(() => {
  useInboxStore.setState((s) => ({ open: { ...s.open, projects: true } }));
  invoke.mockClear();
  useAgentsStore.setState({
    agents: [{ id: "alpha", label: "alpha" } as never, { id: "beta", label: "beta" } as never],
    loading: false,
    error: null,
  });
  useTabsStore.setState({ tabs: [], activeTabId: null });
});
afterEach(cleanup);

/** Answer the in-app confirmation that is open now. */
function answerConfirm(ok: boolean) {
  expect(useConfirmStore.getState().pending).toBeTruthy();
  useConfirmStore.getState().settle(ok);
}

const row = (id: string) => document.querySelector(`[data-testid='project-row'][data-agent-id='${id}']`) as HTMLElement;

describe("B152 the project row's menu", () => {
  it("a right-click opens it with Project settings and Remove from list", () => {
    render(<AgentSidebar />);
    fireEvent.contextMenu(row("beta"), { clientX: 40, clientY: 200 });
    const menu = screen.getByTestId("project-row-menu");
    expect(menu.textContent).toContain("Project settings");
    expect(menu.textContent).toContain("Remove from list");
  });

  it("Remove asks first; Cancel removes nothing, OK removes that project once", async () => {
    render(<AgentSidebar />);
    fireEvent.contextMenu(row("beta"), { clientX: 40, clientY: 200 });
    fireEvent.click(screen.getByTestId("project-menu-remove"));
    await waitFor(() => expect(useConfirmStore.getState().pending?.message ?? "").toContain("folder on disk stays"));
    answerConfirm(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "remove_project")).toHaveLength(0);

    fireEvent.contextMenu(row("beta"), { clientX: 40, clientY: 200 });
    fireEvent.click(screen.getByTestId("project-menu-remove"));
    await waitFor(() => expect(useConfirmStore.getState().pending?.message ?? "").toContain("folder on disk stays"));
    answerConfirm(true);
    await waitFor(() =>
      expect(invoke.mock.calls.filter(([cmd]) => cmd === "remove_project")).toEqual([["remove_project", { id: "beta" }]]),
    );
  });

  // B166 (owner 2026-10-13: "still no right-click option"): a macOS two-finger click sends a wheel
  // event with no movement as the menu opens, and every wheel closed it. FAILS BEFORE: closed.
  it("a wheel event with no movement keeps it open; a real scroll closes it", () => {
    render(<AgentSidebar />);
    fireEvent.contextMenu(row("beta"), { clientX: 40, clientY: 200 });
    fireEvent.wheel(window, { deltaX: 0, deltaY: 0 });
    expect(screen.getByTestId("project-row-menu")).toBeTruthy();
    fireEvent.wheel(window, { deltaY: 40 });
    expect(screen.queryByTestId("project-row-menu")).toBeNull();
  });

  it("Shift+F10 opens it from the keyboard, and Esc closes it", () => {
    render(<AgentSidebar />);
    fireEvent.keyDown(row("alpha"), { key: "F10", shiftKey: true });
    expect(screen.getByTestId("project-row-menu")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("project-row-menu")).toBeNull();
  });
});
