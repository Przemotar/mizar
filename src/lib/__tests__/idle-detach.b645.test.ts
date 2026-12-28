// E3 B645: a docked pane idle for 30 min lets its session go (its attach ends, the session stays in
// Claude Code's background); restoring it from the dock attaches it again.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const closeSession = vi.fn((_id: string, _keep?: boolean) => Promise.resolve());
vi.mock("@/lib/ipc/sessions", () => ({ closeSession: (id: string, keep?: boolean) => closeSession(id, keep) }));

import { shouldForget, shouldSleep, startIdleDetach } from "@/lib/idle-detach";

/** the module's threshold: 30 min docked and idle */
const IDLE_DETACH_MS = 30 * 60_000;
type SleepFacts = Parameters<typeof shouldSleep>[1];
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import type { PaneActivity } from "@/stores/paneActivityStore";

const NOW = 1_800_000_000_000;
const tab = (over: Partial<Tab> = {}): Tab =>
  ({
    tabId: "tab-alpha",
    agentId: "alpha",
    label: "alpha",
    session: { session_id: "aaaaaaaa-0000-0000-0000-000000000001" },
    status: "ready",
    overrides: {},
    minimized: true,
    ...over,
  }) as Tab;
const idle: PaneActivity = { lastActivityTs: NOW - IDLE_DETACH_MS - 1, lastEndTurnTs: NOW - IDLE_DETACH_MS - 1, lastUserInputTs: NOW - 2 * IDLE_DETACH_MS };
const facts = (over: Partial<SleepFacts> = {}): SleepFacts => ({ dockedAt: NOW - IDLE_DETACH_MS, activity: idle, menuOpen: false, queued: 0, now: NOW, ...over });

describe("E3 B645: when a docked pane lets its session go", () => {
  it("docked 30 min with its session idle 30 min: it sleeps", () => {
    expect(shouldSleep(tab(), facts())).toBe(true);
  });

  it("a pane on screen, docked for less, or already asleep keeps its session", () => {
    expect(shouldSleep(tab({ minimized: false }), facts())).toBe(false);
    expect(shouldSleep(tab(), facts({ dockedAt: NOW - IDLE_DETACH_MS + 60_000 }))).toBe(false);
    expect(shouldSleep(tab({ asleep: true }), facts())).toBe(false);
  });

  it("E9: a pane another window holds never sleeps - its wake would attach and kick that window", () => {
    expect(shouldSleep(tab({ sharedSince: NOW - 2 * IDLE_DETACH_MS }), facts())).toBe(false);
  });

  it("recent work, a running turn, a question, a queued message or background jobs keep it", () => {
    expect(shouldSleep(tab(), facts({ activity: { ...idle, lastEndTurnTs: NOW - 60_000 } }))).toBe(false);
    expect(shouldSleep(tab(), facts({ activity: { ...idle, lastActivityTs: NOW - 1_000 } }))).toBe(false);
    expect(shouldSleep(tab(), facts({ menuOpen: true }))).toBe(false);
    expect(shouldSleep(tab(), facts({ queued: 1 }))).toBe(false);
    expect(shouldSleep(tab(), facts({ activity: { ...idle, backgroundRunning: 1 } }))).toBe(false);
    expect(shouldSleep(tab(), facts({ activity: { ...idle, waitingAgents: 2 } }))).toBe(false);
  });

  it("a pane with no session, still starting, ended, or not a session pane keeps nothing to let go", () => {
    expect(shouldSleep(tab({ session: null }), facts())).toBe(false);
    expect(shouldSleep(tab({ status: "spawning" }), facts())).toBe(false);
    expect(shouldSleep(tab({ status: "ended" }), facts())).toBe(false);
    expect(shouldSleep(tab({ kind: "terminal" }), facts())).toBe(false);
  });
});

describe("B928: an asleep pane leaves the list after three days", () => {
  const D = 24 * 3600_000;
  it("never a pinned one, one with unsent words or an unknown last request, or one that still holds its session", () => {
    const asleep = tab({ asleep: true });
    const f = { last: NOW - 3 * D, pinned: false, draft: false, now: NOW };
    expect(shouldForget(asleep, f)).toBe(true);
    expect(shouldForget(asleep, { ...f, last: NOW - 3 * D + 1 })).toBe(false);
    expect(shouldForget(asleep, { ...f, pinned: true })).toBe(false);
    expect(shouldForget(asleep, { ...f, draft: true })).toBe(false);
    expect(shouldForget(asleep, { ...f, last: null })).toBe(false);
    expect(shouldForget(tab(), f)).toBe(false);
  });
});

describe("E3 B645: sleep, then wake on restore", () => {
  let off: () => void = () => {};
  beforeEach(() => {
    vi.useFakeTimers();
    closeSession.mockClear();
  });
  afterEach(() => {
    off();
    vi.useRealTimers();
  });

  it("the docked idle pane lets go with a keep-running close; restoring it opens its session again in its place", async () => {
    const t0 = Date.now();
    const openTab = vi.fn(() => Promise.resolve());
    const closeTab = vi.fn((id: string) => {
      useTabsStore.setState((s) => ({ tabs: s.tabs.filter((x) => x.tabId !== id) }));
      return Promise.resolve();
    });
    useTabsStore.setState({ tabs: [tab({ sessionTitle: "Alpha build" })], openTab, closeTab } as never);
    off = startIdleDetach();
    // docked and idle: the first look notes the dock, a look 30 min later lets go
    const quiet = { lastActivityTs: t0 - IDLE_DETACH_MS, lastEndTurnTs: t0 - IDLE_DETACH_MS, lastUserInputTs: 0 };
    const { usePaneActivityStore } = await import("@/stores/paneActivityStore");
    usePaneActivityStore.setState((s) => ({ byTab: { ...s.byTab, "tab-alpha": quiet } }));
    await vi.advanceTimersByTimeAsync(61_000);
    expect(closeSession).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(IDLE_DETACH_MS + 61_000);
    expect(closeSession).toHaveBeenCalledExactlyOnceWith("aaaaaaaa-0000-0000-0000-000000000001", true);
    expect(useTabsStore.getState().tabs[0]?.asleep).toBe(true);
    // he restores it from the dock: the pane attaches its session again (a resume of its own id)
    useTabsStore.setState((s) => ({ tabs: s.tabs.map((x) => ({ ...x, minimized: false })) }));
    await vi.advanceTimersByTimeAsync(0);
    expect(closeTab).toHaveBeenCalledWith("tab-alpha", { carried: true, keep: true });
    expect(openTab).toHaveBeenCalledOnce();
    expect(openTab.mock.calls[0]).toMatchObject(["alpha", "alpha", { resume_uuid: "aaaaaaaa-0000-0000-0000-000000000001" }, expect.anything(), { title: "Alpha build" }]);
  });
});
