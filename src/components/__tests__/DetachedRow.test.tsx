// @vitest-environment jsdom
//
// A session no pane shows, as a row of the list, with what can be done to it: T1872 Open, B928 the star and the X, B378 Pin and nothing typed from the list, B459 / B462
// watch on click and Take over (idle at once, working after its turn, Now, Cancel, the failures).

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostedSession, MachineSession } from "@/lib/tauri";

const list = vi.hoisted(() => vi.fn());
const endOutside = vi.hoisted(() => vi.fn());
const endBackground = vi.hoisted(() => vi.fn());
const exitBackground = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<typeof import("@/lib/tauri")>()),
  listMachineSessions: list,
  endOutsideSession: endOutside,
  endBackgroundSession: endBackground,
  exitBackgroundSession: exitBackground,
}));

import { SessionList } from "@/components/sidebar/SessionList";
import { useSessionList } from "@/lib/session-list";
import { readIdlePins } from "@/lib/background-sessions";
import { cancelTakeOver, takeOver, takeoverTick, useTakeover } from "@/lib/take-over";
import { useAgentsStore } from "@/stores/agentsStore";
import { useDetachedSessionsStore } from "@/stores/detachedSessionsStore";
import { UNDO_MS, useInboxStore } from "@/stores/inboxStore";
import { usePinStore } from "@/stores/pinStore";
import { useTabsStore } from "@/stores/tabsStore";

const NOW = Date.now();
const H = 3_600_000;
const hosted = (uuid: string, idleMs: number, cwd = "/mock/alpha"): HostedSession => ({
  session_uuid: uuid,
  cwd,
  started_at: NOW - 9 * 24 * H,
  claude_pid: 100,
  host_pid: 200,
  memory_bytes: 300 * 1024 * 1024,
  exited: false,
  last_activity_ms: NOW - idleMs,
});
// the backend sends the state in the sidebar's words beside the registry's raw status (cc_status)
const word = (status: string) => (status === "busy" || status === "shell" ? "working" : status);
const machine = (over: Partial<MachineSession>): MachineSession => {
  const s: MachineSession = {
    session_uuid: "s1",
    pid: 7,
    cwd: "/mock/alpha/.claude/worktrees/phone_1",
    status: "busy",
    name: "alpha-66",
    kind: "interactive",
    entrypoint: "sdk-cli",
    started_at: NOW - 65 * 60_000,
    title: null,
    ...over,
  };
  return { state: word(s.status), ...s };
};
function List() {
  return <SessionList list={useSessionList()} />;
}
const show = (hosted: HostedSession[], machine: MachineSession[]) => {
  useDetachedSessionsStore.setState({ hosted, machine, read: true, lastRequest: {} } as never);
  render(<List />);
};
const showBackground = (h: HostedSession) => show([h], []);
const showOutside = (m: MachineSession) => show([], [m]);
const takeOverButton = () => screen.getByTestId("outside-session-take-over") as HTMLButtonElement;

const openTab = vi.fn();
beforeEach(() => {
  window.localStorage.clear();
  list.mockReset();
  endOutside.mockReset();
  endOutside.mockResolvedValue(true);
  endBackground.mockReset();
  endBackground.mockResolvedValue(true);
  exitBackground.mockReset();
  openTab.mockReset();
  openTab.mockResolvedValue(undefined);
  useTakeover.setState({ armed: null, failed: null });
  usePinStore.setState({ pins: new Set(), info: {} });
  useInboxStore.setState({ closing: {}, closes: [], undo: null, open: { old: true, settled: false, muted: false, projects: false } });
  useAgentsStore.setState({ agents: [{ id: "a", label: "alpha", working_dir: "/mock/alpha" }] } as never);
  useTabsStore.setState({ tabs: [], activeTabId: null, openTab, tabsLimit: 12 } as never);
});
afterEach(() => {
  cancelTakeOver();
  cleanup();
});

describe("T1872 / B378: a session in the background", () => {
  it("says how long it has been quiet, and nothing is typed from the list", () => {
    showBackground(hosted("bg-old", 30 * H));
    expect(screen.getByTestId("background-session-row").textContent).toContain("1d");
    expect(exitBackground).not.toHaveBeenCalled();
  });

  it("B928: the star is stored with the sessions never ended for being idle", () => {
    showBackground(hosted("bg-old", 30 * H));
    expect(screen.getByTestId("inbox-pin").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByTestId("inbox-pin"));
    expect(screen.getByTestId("inbox-pin").getAttribute("aria-pressed")).toBe("true");
    expect(readIdlePins().has("bg-old")).toBe(true);
  });

  it("B928: the X takes it off the list; it ends once its Undo is gone, and Undo keeps it", async () => {
    vi.useFakeTimers();
    showBackground(hosted("bg-fresh", 2 * H));
    fireEvent.click(screen.getByTestId("inbox-close"));
    expect(useInboxStore.getState().closing).toEqual({ "bg-fresh": true });
    act(() => useInboxStore.getState().runUndo());
    expect(useInboxStore.getState().closing).toEqual({});
    fireEvent.click(screen.getByTestId("inbox-close"));
    expect(endBackground).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 1));
    expect(endBackground).toHaveBeenCalledExactlyOnceWith("bg-fresh");
    expect(useInboxStore.getState().closing).toEqual({});
    vi.useRealTimers();
  });

  it("a click attaches it in a pane of its project", async () => {
    showBackground(hosted("bg-fresh", 2 * H));
    fireEvent.click(screen.getByTestId("background-session-open"));
    await waitFor(() => expect(openTab).toHaveBeenCalledWith("a", "alpha", { resume_uuid: "bg-fresh", working_dir_override: "/mock/alpha" }));
  });
});

describe("B459 / B462: a session another program holds", () => {
  it("a click opens a watching pane, once; Take over does not", () => {
    showOutside(machine({}));
    const open = screen.getByTestId("outside-session-open");
    fireEvent.click(open);
    fireEvent.click(open);
    const tabs = useTabsStore.getState().tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ kind: "watch", tabId: "watch-s1", label: "alpha", session: null });
    act(() => useTabsStore.setState({ tabs: [] }));
    fireEvent.click(takeOverButton());
    expect(useTabsStore.getState().tabs).toHaveLength(0);
  });

  it("ends an idle holder of any origin, then resumes in a pane, in its own worktree", async () => {
    const s = machine({ status: "idle", entrypoint: "cli", title: "Reset the fader" });
    list.mockResolvedValue([s]);
    showOutside(s);
    fireEvent.click(takeOverButton());
    await waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
    expect(endOutside).toHaveBeenCalledWith("s1", false);
    expect(endOutside.mock.invocationCallOrder[0]).toBeLessThan(openTab.mock.invocationCallOrder[0]!);
    expect(openTab).toHaveBeenCalledWith("a", "alpha", { resume_uuid: "s1", working_dir_override: s.cwd }, undefined, { title: "Reset the fader" });
  });

  it("waits for a working session's turn to end, then takes it", async () => {
    list.mockResolvedValue([machine({})]);
    showOutside(machine({}));
    fireEvent.click(takeOverButton());
    await waitFor(() => expect(screen.getByTestId("outside-session-row").textContent).toContain("after this turn"));
    await act(() => takeoverTick());
    expect(openTab).not.toHaveBeenCalled();
    list.mockResolvedValue([machine({ status: "idle" })]);
    await act(() => takeoverTick());
    await waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
    expect(endOutside).toHaveBeenCalledTimes(1);
    expect(useTakeover.getState().armed).toBeNull();
  });

  it("Now ends a working session at once, by force, and takes it", async () => {
    list.mockResolvedValue([machine({})]);
    showOutside(machine({}));
    fireEvent.click(takeOverButton());
    expect(endOutside).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId("outside-session-now"));
    await waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
    expect(endOutside).toHaveBeenCalledWith("s1", true);
  });

  it("Cancel leaves the session where it runs", async () => {
    list.mockResolvedValue([machine({})]);
    showOutside(machine({}));
    fireEvent.click(takeOverButton());
    fireEvent.click(await screen.findByTestId("outside-session-cancel"));
    list.mockResolvedValue([machine({ status: "idle" })]);
    await act(() => takeoverTick());
    expect(openTab).not.toHaveBeenCalled();
    expect(endOutside).not.toHaveBeenCalled();
    expect(await screen.findByTestId("outside-session-take-over")).toBeTruthy();
  });

  it("a failed read is not a holder gone; a holder that ended by itself just resumes", async () => {
    list.mockResolvedValue([machine({})]);
    showOutside(machine({}));
    fireEvent.click(takeOverButton());
    list.mockRejectedValue(new Error("no read"));
    await act(() => takeoverTick());
    expect(openTab).not.toHaveBeenCalled();
    list.mockReset();
    list.mockResolvedValue([]);
    await act(() => takeoverTick());
    await waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
  });

  it("attaches to Claude Code's own background without ending anything", async () => {
    const s = machine({ status: "idle", kind: "bg", entrypoint: "cli" });
    list.mockResolvedValue([s]);
    showOutside(s);
    fireEvent.click(takeOverButton());
    await waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
    expect(endOutside).not.toHaveBeenCalled();
  });

  it("offers no take over for a folder with no project, and still lets you watch it", () => {
    showOutside(machine({ cwd: "/mock/gamma/work", status: "idle" }));
    // I0033: the badge's initials are agentInitials' (the folder's name stands for the project)
    expect(screen.getByTestId("outside-session-row").querySelector(".lc-row-sign")?.textContent).toBe("WO");
    expect(takeOverButton().disabled).toBe(true);
    expect(takeOverButton().title).toContain("Add the folder");
    fireEvent.click(screen.getByTestId("outside-session-open"));
    expect(useTabsStore.getState().tabs[0]).toMatchObject({ kind: "watch", label: "work" });
  });

  it("opens nothing when the holder did not end, and says so on the row", async () => {
    endOutside.mockResolvedValue(false);
    const s = machine({ status: "idle" });
    list.mockResolvedValue([s]);
    showOutside(s);
    fireEvent.click(takeOverButton());
    await waitFor(() => expect(screen.getByTestId("outside-session-row").textContent).toContain("could not take over"));
    expect(openTab).not.toHaveBeenCalled();
  });

  it("ends nothing when no pane can open", async () => {
    useTabsStore.setState({ tabsLimit: 0 } as never);
    const s = machine({ status: "idle" });
    list.mockResolvedValue([s]);
    showOutside(s);
    fireEvent.click(takeOverButton());
    await waitFor(() => expect(screen.getByTestId("outside-session-row").textContent).toContain("could not take over"));
    expect(endOutside).not.toHaveBeenCalled();
  });

  it("says so when the pane could not open", async () => {
    openTab.mockRejectedValue(new Error("Tabs limit reached"));
    const s = machine({ status: "idle" });
    list.mockResolvedValue([s]);
    showOutside(s);
    fireEvent.click(takeOverButton());
    await waitFor(() => expect(screen.getByTestId("outside-session-row").textContent).toContain("could not take over"));
  });

  it("a watching pane gives its place to the working pane", async () => {
    const s = machine({ status: "idle" });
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
    takeOver(s); // the watching pane's own button: the list leaves its session to the pane
    await waitFor(() => expect(moveTab).toHaveBeenCalledWith("t3", 0));
    expect(closeTab).toHaveBeenCalledWith("watch-s1");
  });
});
