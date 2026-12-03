// @vitest-environment jsdom
//
// B807 (a UX pass 3.12): a pane closed with Keep running left its session in no place for up to
// ~2 s - the pane went at once and the background list named the session only on a later read. The
// close announces the kept session and the list shows its row at once, until its own read names it.
// FAILS BEFORE: no row until the list's read (no announcement, no kept rows).
import { describe, it, expect, beforeEach, vi } from "vitest";

const closeSession = vi.fn(async () => undefined);
const listBackgroundSessions = vi.fn(async () => [] as unknown[]);
vi.mock("@/lib/tauri", () => ({
  spawnSession: vi.fn(),
  closeSession: (...a: unknown[]) => closeSession(...(a as [])),
  listBackgroundSessions: () => listBackgroundSessions(),
  listMachineSessions: async () => [],
  sessionLastLines: async () => [],
  listenEvent: async () => () => {},
}));
// the close's lazy imports finish before the next test (they load after a test otherwise)
const settle = () => new Promise((r) => setTimeout(r, 200));

import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { useDetachedSessionsStore, withKept, KEPT_ROW_MS } from "@/stores/detachedSessionsStore";
import { PANE_KEPT_EVENT } from "@/lib/background-sessions";
import type { HostedSession } from "@/lib/tauri";

const tab = (id: string): Tab =>
  ({
    tabId: id,
    agentId: "alpha",
    label: "alpha",
    sessionTitle: "Fix the parser",
    session: { session_id: `s-${id}`, agent_id: "alpha", working_dir: "/repo", spawned_at: "2026-12-03T15:00:00Z" },
    status: "ready",
    overrides: {},
  }) as Tab;
const listed = (uuid: string): HostedSession => ({ session_uuid: uuid, cwd: "/repo", started_at: 1, claude_pid: 9, host_pid: 8, memory_bytes: 1, exited: false, last_activity_ms: 2 });

describe("B807 - a kept session has its background row from the close's own frame", () => {
  beforeEach(() => {
    closeSession.mockClear();
    useTabsStore.setState({ tabs: [tab("a"), tab("b")], activeTabId: "a" } as never);
    useDetachedSessionsStore.setState({ hosted: [], kept: {}, read: true } as never);
  });

  it("the close with Keep announces the session with the pane's facts, in the same step the pane goes", async () => {
    const seen: HostedSession[] = [];
    const on = (e: Event) => {
      seen.push((e as CustomEvent<HostedSession>).detail);
      // announced after the pane left the grid, before the close's process work
      expect(useTabsStore.getState().tabs.map((t) => t.tabId)).toEqual(["b"]);
      expect(closeSession).not.toHaveBeenCalled();
    };
    window.addEventListener(PANE_KEPT_EVENT, on);
    const closing = useTabsStore.getState().closeTab("a", { keep: true });
    window.removeEventListener(PANE_KEPT_EVENT, on);
    await closing;
    await settle();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ session_uuid: "s-a", cwd: "/repo", title: "Fix the parser", exited: false });
  });

  it("a close that ends the session announces nothing", async () => {
    const on = vi.fn();
    window.addEventListener(PANE_KEPT_EVENT, on);
    const closing = useTabsStore.getState().closeTab("a");
    window.removeEventListener(PANE_KEPT_EVENT, on);
    await closing;
    await settle();
    expect(on).not.toHaveBeenCalled();
  });

  it("the kept row stands until the list names the session, and is then the list's own", async () => {
    const row = { ...listed("s-a"), claude_pid: null, host_pid: 0, memory_bytes: null };
    useDetachedSessionsStore.getState().keepRow(row);
    expect(useDetachedSessionsStore.getState().hosted.map((h) => h.session_uuid)).toEqual(["s-a"]);
    // the list's first read does not name it yet: the row stays
    listBackgroundSessions.mockResolvedValueOnce([]);
    await useDetachedSessionsStore.getState().refresh();
    expect(useDetachedSessionsStore.getState().hosted.map((h) => h.session_uuid)).toEqual(["s-a"]);
    // the next names it: the list's row replaces the kept one
    listBackgroundSessions.mockResolvedValueOnce([listed("s-a")]);
    await useDetachedSessionsStore.getState().refresh();
    const s = useDetachedSessionsStore.getState();
    expect(s.hosted).toHaveLength(1);
    expect(s.hosted[0]!.claude_pid).toBe(9);
    expect(s.kept).toEqual({});
  });

  it("a kept row the list never names goes after KEPT_ROW_MS", () => {
    const row = listed("s-gone");
    const kept = { "s-gone": { row, until: 1000 + KEPT_ROW_MS } };
    expect(withKept([], kept, 1000).hosted).toHaveLength(1);
    expect(withKept([], kept, 1000 + KEPT_ROW_MS + 1).hosted).toHaveLength(0);
  });
});
