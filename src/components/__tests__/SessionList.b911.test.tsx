// @vitest-environment jsdom
// B911: the left panel's sessions off the real stores: the groups (B628, D0096, D0101), the words of a row (B217), what the
// user does to one and its Undo (D0033, B928), rows that keep their places under the pointer, and Ctrl/Cmd+J.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionList } from "@/components/sidebar/SessionList";
import { handleGlobalShortcut, type ShortcutContext } from "@/lib/app-shell/global-shortcuts";
import { goToNextWaiting } from "@/lib/open-session-item";
import { useSessionList } from "@/lib/session-list";
import { NO_MARKS } from "@/lib/sidebar-inbox";
import type { HostedSession, MachineSession } from "@/lib/tauri";
import { useAgentsStore } from "@/stores/agentsStore";
import { useDetachedSessionsStore } from "@/stores/detachedSessionsStore";
import { useInboxStore } from "@/stores/inboxStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { noteSeen, seenAt } from "@/stores/paneSignalStore";
import { usePinStore } from "@/stores/pinStore";
import { useQuietRulesStore } from "@/lib/quiet-rules";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

const NOW = Date.now();
const MIN = 60_000;
const tab = (id: string, extra: Partial<Tab> = {}): Tab =>
  ({ tabId: id, agentId: "alpha", label: "alpha", sessionTitle: `${id} work`, status: "ready", overrides: {}, session: { session_id: `s-${id}`, working_dir: "/mock/alpha", agent_id: "alpha" }, ...extra }) as Tab;
const finished = (ago: number) => ({ lastActivityTs: NOW - ago, lastEndTurnTs: NOW - ago, lastUserInputTs: NOW - ago - MIN });
const works = (since: number) => ({ lastActivityTs: NOW, lastEndTurnTs: 0, lastUserInputTs: NOW - since, turnStartTs: NOW - since, ptyBusy: true });
const kept = (uuid: string, cwd: string, cc_state: string, ago = MIN): HostedSession => ({ session_uuid: uuid, cwd, title: `${uuid} title`, cc_state, started_at: NOW - 9 * MIN, claude_pid: uuid.length, host_pid: 1, memory_bytes: null, exited: false, last_activity_ms: NOW - ago }) as HostedSession;

function set({ tabs = [] as Tab[], activity = {}, menu = {}, hosted = [] as HostedSession[], machine = [] as MachineSession[], active = null as string | null }) {
  useTabsStore.setState({ tabs, activeTabId: active, soloTabId: null, tabsLimit: 12 } as never);
  usePaneActivityStore.setState({ byTab: activity, menuOpenByTab: menu, reportOnlyByTab: {} } as never);
  useDetachedSessionsStore.setState({ hosted, machine, read: true, lastRequest: {} } as never);
}
function List() {
  return <SessionList list={useSessionList()} />;
}
const rows = () => [...document.querySelectorAll<HTMLElement>(".lc-row")];
const keys = () => rows().map((r) => r.dataset.row);
const row = (key: string) => document.querySelector<HTMLElement>(`.lc-row[data-row="${key}"]`)!;
const deed = (key: string, id: string) => fireEvent.click(within(row(key)).getByTestId(id));

beforeEach(() => {
  window.localStorage.clear();
  useInboxStore.setState({ ...NO_MARKS, settled: {}, open: { old: false, settled: false, muted: false, projects: false }, undo: null, closes: [], closing: {} });
  useQuietRulesStore.setState({ byProject: {} });
  usePinStore.setState({ pins: new Set(), info: {} });
  useAgentsStore.setState({ agents: [{ id: "alpha", label: "alpha", working_dir: "/mock/alpha" }, { id: "beta", label: "beta", working_dir: "/mock/beta" }] } as never);
  set({});
});
afterEach(cleanup);

describe("the groups", () => {
  it("what waits stands on top without a heading, then Working and Seen with their number", () => {
    set({ tabs: [tab("g-quiet"), tab("g-works"), tab("g-asks")], activity: { "g-asks": finished(MIN), "g-works": works(3 * MIN) }, menu: { "g-asks": true } });
    noteSeen("g-quiet", NOW);
    render(<List />);
    expect(keys()).toEqual(["g-asks", "g-works", "g-quiet"]);
    expect(within(screen.getByTestId("inbox-working")).getByRole("heading").textContent).toBe("Working1");
    expect(within(screen.getByTestId("inbox-seen")).getByRole("heading").textContent).toBe("Seen1");
    expect(within(screen.getByTestId("inbox-back")).queryByRole("heading")).toBeNull();
  });

  it("a session with no pane joins by the same rules; until the first answer there is none", () => {
    set({ hosted: [kept("b-asks", "/mock/beta", "needs-you"), kept("b-works", "/mock/alpha", "working"), kept("b-old", "/mock/alpha", "idle", 30 * 60 * MIN)] });
    render(<List />);
    expect(keys()).toEqual(["b-asks", "b-works"]);
    expect(screen.getByTestId("inbox-fold-old").textContent).toBe("Older than a day1");
    fireEvent.click(screen.getByTestId("inbox-fold-old"));
    expect(keys()).toEqual(["b-asks", "b-works", "b-old"]);
    act(() => useDetachedSessionsStore.setState({ read: false }));
    expect(keys()).toEqual([]);
  });

  it("D0101: a muted project stands in one folded row, lit only for a question; Undo brings it back", () => {
    set({ hosted: [kept("m-done", "/mock/alpha", "done"), kept("m-works", "/mock/alpha/.claude/worktrees/run-1", "working"), kept("m-asks", "/mock/alpha", "needs-you"), kept("m-other", "/mock/elsewhere", "done")] });
    render(<List />);
    deed("m-done", "inbox-mute");
    expect(keys().sort()).toEqual(["m-asks", "m-other"]);
    fireEvent.click(screen.getByTestId("inbox-fold-muted"));
    expect(row("m-done").className).toContain("is-quiet");
    expect(row("m-done").className).not.toContain("is-lit");
    expect(row("m-asks").className).toContain("is-lit");
    fireEvent.click(screen.getByTestId("inbox-undo-button"));
    expect(screen.queryByTestId("inbox-fold-muted")).toBeNull();
    // a folder no project holds is muted by itself, and the rule outlives a restart
    deed("m-other", "inbox-mute");
    expect(Object.values(JSON.parse(window.localStorage.getItem("cl-quiet-rules-v1")!))).toContainEqual({ mode: "muted" });
  });

  it("D0096: the star holds a session on top, and keeps its row when it has ended", () => {
    set({ hosted: [kept("p-1", "/mock/alpha", "idle"), kept("p-2", "/mock/beta", "needs-you")] });
    render(<List />);
    deed("p-1", "inbox-pin");
    expect(keys()).toEqual(["p-1", "p-2"]);
    act(() => useDetachedSessionsStore.setState({ hosted: [] }));
    expect(keys()).toEqual(["p-1"]);
    expect(row("p-1").textContent).toContain("ended");
    deed("p-1", "inbox-close"); // only its pin is left to close
    expect(keys()).toEqual([]);
  });
});

describe("a row", () => {
  it("says whose it is, what it is about, what waits and how long; not what the project is called twice", () => {
    set({ tabs: [tab("r-asks"), tab("r-bare", { sessionTitle: "alpha" })], activity: { "r-asks": finished(4 * MIN) }, menu: { "r-asks": true } });
    noteSeen("r-bare", NOW);
    render(<List />);
    expect(row("r-asks").textContent).toBe("ALalphaquestion4mr-asks work");
    expect(row("r-bare").textContent!.match(/alpha/g)).toHaveLength(1);
  });

  it("work and rest have no word of their own: the group says it; a subagent's wait has", () => {
    set({ tabs: [tab("w-1"), tab("w-2")], activity: { "w-1": works(3 * MIN), "w-2": { ...finished(MIN), backgroundAgents: 1, backgroundRunning: 1 } } });
    noteSeen("w-2", NOW);
    render(<List />);
    expect(within(row("w-1")).queryByTestId("sidebar-session-state")).toBeNull();
    expect(within(row("w-2")).getByTestId("sidebar-session-state").textContent).toBe("subagent");
  });

  it("the sign is an outline for a session that is not on the screen, and a click brings its pane back", () => {
    set({ tabs: [tab("s-on"), tab("s-off", { minimized: true })], active: "s-on" });
    render(<List />);
    expect(row("s-on").querySelector(".lc-row-sign")!.hasAttribute("data-off")).toBe(false);
    expect(row("s-off").querySelector(".lc-row-sign")!.hasAttribute("data-off")).toBe(true);
    fireEvent.click(within(row("s-off")).getByTestId("sidebar-session-row"));
    expect(useTabsStore.getState().tabs.find((t) => t.tabId === "s-off")!.minimized).toBe(false);
    expect(useTabsStore.getState().activeTabId).toBe("s-off");
  });

  it("a right click offers the same for both kinds; unread only for a finished session already seen", () => {
    set({ tabs: [tab("c-1")], activity: { "c-1": finished(10 * MIN) }, hosted: [kept("c-2", "/mock/beta", "idle")] });
    noteSeen("c-1", NOW);
    render(<List />);
    fireEvent.contextMenu(within(row("c-2")).getByTestId("background-session-open"));
    expect(screen.queryByTestId("sidebar-mark-unread")).toBeNull();
    expect(screen.getByTestId("inbox-menu-close")).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId("sidebar-session-menu"), { key: "Escape" });
    fireEvent.contextMenu(within(row("c-1")).getByTestId("sidebar-session-row"));
    fireEvent.click(screen.getByTestId("sidebar-mark-unread"));
    expect(seenAt("c-1")).toBeLessThan(NOW - 9 * MIN);
    expect(row("c-1").className).toContain("is-lit");
  });
});

describe("put away and taken back", () => {
  const shortcut = (key: string) => act(() => handleGlobalShortcut(new KeyboardEvent("keydown", { key, ctrlKey: true, cancelable: true }), { overlayOpen: false, togglePalette: vi.fn(), toggleShortcuts: vi.fn(), toggleSettings: vi.fn(), toggleSearch: vi.fn(), toggleSidebar: vi.fn() } as ShortcutContext));

  it("Settle, by the button or E, folds the row away; Undo and Ctrl+Z bring it back", () => {
    set({ tabs: [tab("u-1"), tab("u-2")] });
    noteSeen("u-1", NOW);
    noteSeen("u-2", NOW - 1);
    render(<List />);
    deed("u-1", "inbox-settle");
    expect(keys()).toEqual(["u-2"]);
    expect(screen.getByTestId("inbox-fold-settled").textContent).toBe("Settled1");
    expect(screen.getByTestId("inbox-undo").textContent).toContain("Settled alpha · u-1 work");
    fireEvent.click(screen.getByTestId("inbox-undo-button"));
    expect(keys()).toEqual(["u-1", "u-2"]);
    fireEvent.keyDown(within(row("u-1")).getByTestId("sidebar-session-row"), { key: "e" });
    expect(keys()).toEqual(["u-2"]);
    shortcut("z");
    expect(keys()).toEqual(["u-1", "u-2"]);
  });

  it("the Undo leaves after its 5 s although the list is drawn again on every tick", () => {
    vi.useFakeTimers();
    try {
      set({ tabs: [tab("t-1")] });
      const view = render(<List />);
      deed("t-1", "inbox-settle");
      for (let s = 0; s < 4; s++) {
        act(() => vi.advanceTimersByTime(1000));
        view.rerender(<List />);
      }
      expect(screen.getByTestId("inbox-undo")).toBeTruthy();
      act(() => vi.advanceTimersByTime(1100));
      expect(screen.queryByTestId("inbox-undo")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("no row moves under the pointer; what the user does there, or its leaving, puts them in order", () => {
    set({ tabs: [tab("h-1"), tab("h-2")] });
    noteSeen("h-1", NOW);
    noteSeen("h-2", NOW - 1);
    render(<List />);
    const list = screen.getByTestId("session-inbox");
    fireEvent.pointerEnter(list);
    act(() => usePaneActivityStore.setState({ byTab: { "h-2": finished(MIN) }, menuOpenByTab: { "h-2": true } } as never));
    expect(keys()).toEqual(["h-1", "h-2"]); // it lights where it stands
    expect(row("h-2").className).toContain("is-lit");
    fireEvent.pointerLeave(list);
    expect(keys()).toEqual(["h-2", "h-1"]);
    fireEvent.pointerEnter(list);
    deed("h-2", "inbox-settle");
    expect(keys()).toEqual(["h-1"]);
  });
});

describe("Ctrl/Cmd+J", () => {
  it("goes round the ones on the screen first, then to the ones that are not", () => {
    const waits = (ago: number) => finished(ago * MIN);
    set({ tabs: [tab("j-off", { minimized: true }), tab("j-0"), tab("j-1"), tab("j-2")], active: "j-0", activity: { "j-1": waits(3), "j-2": waits(2), "j-off": waits(1) }, menu: { "j-1": true, "j-2": true, "j-off": true } });
    const went: (string | null)[] = [];
    for (let i = 0; i < 4; i++) {
      goToNextWaiting();
      went.push(useTabsStore.getState().activeTabId);
    }
    expect(went.slice(0, 3)).toEqual(["j-2", "j-1", "j-off"]);
    expect(went[3]).not.toBe("j-off"); // and round again
  });

  it("does nothing when nobody waits", () => {
    set({ tabs: [tab("n-1")], active: "n-1" });
    noteSeen("n-1", NOW);
    goToNextWaiting();
    expect(useTabsStore.getState().activeTabId).toBe("n-1");
  });
});
