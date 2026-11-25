// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MachineSession } from "@/lib/tauri";

const list = vi.hoisted(() => vi.fn());
const endSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", async (orig) => ({ ...(await orig<typeof import("@/lib/tauri")>()), listMachineSessions: list, endOutsideSession: endSession }));
vi.mock("@/lib/visible-poll", () => ({
  pollWhileVisible: (fn: () => void) => {
    fn();
    return () => {};
  },
}));

import { OutsideSessions } from "../session/OutsideSessions";
import { cancelTakeOver, takeoverTick, useTakeover } from "@/lib/take-over";
import { useAgentsStore } from "@/stores/agentsStore";
import { useTabsStore } from "@/stores/tabsStore";

const session = (over: Partial<MachineSession>): MachineSession => ({
  session_uuid: "s1",
  pid: 7,
  cwd: "/mock/alpha/.claude/worktrees/phone_1",
  status: "busy",
  name: "alpha-66",
  kind: "interactive",
  entrypoint: "sdk-cli",
  started_at: Date.now() - 65 * 60_000,
  title: null,
  ...over,
});
const shown = () => render(<OutsideSessions hosted={[]} paneSessionIds={new Set()} />);
const button = () => screen.getByTestId("outside-session-take-over") as HTMLButtonElement;

describe("B459 / B462 OutsideSessions", () => {
  const openTab = vi.fn();
  beforeEach(() => {
    list.mockReset();
    endSession.mockReset();
    endSession.mockResolvedValue(true);
    openTab.mockReset();
    openTab.mockResolvedValue(undefined);
    useTakeover.setState({ armed: null, failed: null });
    useAgentsStore.setState({ agents: [{ id: "a", label: "alpha", working_dir: "/mock/alpha" }] } as never);
    useTabsStore.setState({ tabs: [], activeTabId: null, openTab } as never);
  });
  afterEach(() => {
    cancelTakeOver();
    cleanup();
  });

  it("names the project of a worktree session, its status, age and title", async () => {
    list.mockResolvedValue([session({ title: "Reset the fader" }), session({ session_uuid: "s2", pid: 8, status: "idle", cwd: "/mock/gamma/work" })]);
    shown();
    await waitFor(() => expect(screen.getAllByTestId("outside-session-row")).toHaveLength(2));
    expect(screen.getByText(/Elsewhere on this machine · 2/)).toBeTruthy();
    const [first, second] = screen.getAllByTestId("outside-session-row");
    expect(first.querySelector(".title")?.textContent).toBe("alpha · Reset the fader");
    expect(first.querySelector(".meta")?.textContent).toBe("working · 1 h 5 min");
    expect(second.querySelector(".title")?.textContent).toBe("work · alpha-66");
    expect(second.querySelector(".meta")?.textContent).toBe("idle · 1 h 5 min");
  });

  it("draws nothing when every session is this launcher's", async () => {
    list.mockResolvedValue([session({})]);
    const { container } = render(<OutsideSessions hosted={[]} paneSessionIds={new Set(["s1"])} />);
    await waitFor(() => expect(list).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("a click on the row opens a watching pane, once; the buttons do not", async () => {
    list.mockResolvedValue([session({})]);
    shown();
    const row = await screen.findByTestId("outside-session-row");
    fireEvent.click(row);
    fireEvent.click(row);
    const tabs = useTabsStore.getState().tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ kind: "watch", tabId: "watch-s1", label: "alpha", session: null });
    expect(useTabsStore.getState().activeTabId).toBe("watch-s1");
    await waitFor(() => expect(row.className).toContain("is-watched"));
    useTabsStore.setState({ tabs: [] });
    fireEvent.click(button());
    expect(useTabsStore.getState().tabs).toHaveLength(0);
  });

  it("ends an idle holder of any origin, then resumes in a pane, in its own worktree", async () => {
    const s = session({ status: "idle", entrypoint: "cli", title: "Reset the fader" });
    list.mockResolvedValue([s]);
    shown();
    await waitFor(() => expect(button().disabled).toBe(false));
    fireEvent.click(button());
    await waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
    expect(endSession).toHaveBeenCalledWith("s1", false);
    expect(endSession.mock.invocationCallOrder[0]).toBeLessThan(openTab.mock.invocationCallOrder[0]);
    expect(openTab).toHaveBeenCalledWith("a", "alpha", { resume_uuid: "s1", working_dir_override: s.cwd }, undefined, { title: "Reset the fader" });
  });

  it("waits for a working session's turn to end, then takes it", async () => {
    list.mockResolvedValue([session({})]);
    shown();
    await waitFor(() => expect(button()).toBeTruthy());
    fireEvent.click(button());
    await waitFor(() => expect(screen.getByTestId("outside-session-row").textContent).toContain("after this turn"));
    await act(() => takeoverTick());
    expect(openTab).not.toHaveBeenCalled();
    list.mockResolvedValue([session({ status: "idle" })]);
    await act(() => takeoverTick());
    await waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
    expect(endSession).toHaveBeenCalledTimes(1);
    expect(useTakeover.getState().armed).toBeNull();
  });

  it("Now ends a working session at once, by force, and takes it", async () => {
    list.mockResolvedValue([session({})]);
    shown();
    await waitFor(() => expect(button()).toBeTruthy());
    fireEvent.click(button());
    expect(endSession).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId("outside-session-now"));
    await waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
    expect(endSession).toHaveBeenCalledWith("s1", true);
  });

  it("Cancel leaves the session where it runs", async () => {
    list.mockResolvedValue([session({})]);
    shown();
    await waitFor(() => expect(button()).toBeTruthy());
    fireEvent.click(button());
    fireEvent.click(await screen.findByTestId("outside-session-cancel"));
    list.mockResolvedValue([session({ status: "idle" })]);
    await act(() => takeoverTick());
    expect(openTab).not.toHaveBeenCalled();
    expect(endSession).not.toHaveBeenCalled();
    expect(await screen.findByTestId("outside-session-take-over")).toBeTruthy();
  });

  it("a failed read is not a holder gone; a holder that ended by itself just resumes", async () => {
    list.mockResolvedValue([session({})]);
    shown();
    await waitFor(() => expect(button()).toBeTruthy());
    fireEvent.click(button());
    list.mockRejectedValue(new Error("no read"));
    await act(() => takeoverTick());
    expect(openTab).not.toHaveBeenCalled();
    list.mockReset();
    list.mockResolvedValue([]);
    await act(() => takeoverTick());
    await waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
  });

  it("attaches to Claude Code's own background without ending anything", async () => {
    list.mockResolvedValue([session({ status: "idle", kind: "bg", entrypoint: "cli" })]);
    shown();
    await waitFor(() => expect(button().disabled).toBe(false));
    fireEvent.click(button());
    await waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
    expect(endSession).not.toHaveBeenCalled();
  });

  it("offers no take over for a folder with no project, and still lets you watch it", async () => {
    list.mockResolvedValue([session({ cwd: "/mock/gamma/work", status: "idle" })]);
    shown();
    await waitFor(() => expect(button().disabled).toBe(true));
    expect(button().title).toContain("Add the folder");
    fireEvent.click(screen.getByTestId("outside-session-row"));
    expect(useTabsStore.getState().tabs[0]).toMatchObject({ kind: "watch", label: "work" });
  });

  it("opens nothing when the holder did not end", async () => {
    endSession.mockResolvedValue(false);
    list.mockResolvedValue([session({ status: "idle" })]);
    shown();
    await waitFor(() => expect(button().disabled).toBe(false));
    fireEvent.click(button());
    await waitFor(() => expect(screen.getByTestId("outside-session-row").textContent).toContain("could not take over"));
    expect(openTab).not.toHaveBeenCalled();
  });

  it("ends nothing when no pane can open", async () => {
    useTabsStore.setState({ tabsLimit: 0 } as never);
    list.mockResolvedValue([session({ status: "idle" })]);
    shown();
    await waitFor(() => expect(button().disabled).toBe(false));
    fireEvent.click(button());
    await waitFor(() => expect(screen.getByTestId("outside-session-row").textContent).toContain("could not take over"));
    expect(endSession).not.toHaveBeenCalled();
    useTabsStore.setState({ tabsLimit: 12 } as never);
  });

  it("says so when the pane could not open", async () => {
    openTab.mockRejectedValue(new Error("Tabs limit reached"));
    list.mockResolvedValue([session({ status: "idle" })]);
    shown();
    await waitFor(() => expect(button().disabled).toBe(false));
    fireEvent.click(button());
    await waitFor(() => expect(screen.getByTestId("outside-session-row").textContent).toContain("could not take over"));
  });

  it("a watching pane gives its place to the working pane", async () => {
    const s = session({ status: "idle" });
    const closeTab = vi.fn(async (id: string) => useTabsStore.setState({ tabs: useTabsStore.getState().tabs.filter((t) => t.tabId !== id) }));
    const moveTab = vi.fn();
    const other = { tabId: "t2", agentId: "b", label: "beta", session: null, status: "ready", overrides: {} };
    useTabsStore.setState({
      tabs: [{ tabId: "watch-s1", kind: "watch", watching: s, agentId: "a", label: "alpha", session: null, status: "ready", overrides: {} }, other],
      closeTab,
      moveTab,
      openTab: vi.fn(async () => {
        useTabsStore.setState({ tabs: [...useTabsStore.getState().tabs, { ...other, tabId: "t3", overrides: { resume_uuid: "s1" } }] } as never);
      }),
    } as never);
    list.mockResolvedValue([s]);
    shown();
    await waitFor(() => expect(button().disabled).toBe(false));
    fireEvent.click(button());
    await waitFor(() => expect(moveTab).toHaveBeenCalledWith("t3", 0));
    expect(closeTab).toHaveBeenCalledWith("watch-s1");
  });
});
