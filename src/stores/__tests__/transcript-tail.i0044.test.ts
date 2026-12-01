// I0044 (E19, B682 / mizar-running-list): one reader of a session's transcript tail. It reads when a
// session is held and when its files change (the Rust watcher's projects-changed), never on a clock;
// the newest request reaches the clock of every pane that shows the session.
import { beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.fn();
const rust = vi.hoisted(() => ({ emit: (_p: { sessions: string[]; subagents: string[] }) => {} }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  sessionLastLines: async (items: Array<[string, string]>) => {
    reads(items);
    return items.map(([, uuid]) => ({ uuid, line: `last of ${uuid}`, last_request_ms: 1_000 + reads.mock.calls.length }));
  },
  listenEvent: (_name: string, handler: (p: { sessions: string[]; subagents: string[] }) => void) => {
    rust.emit = handler;
    return Object.assign(() => {}, { ready: Promise.resolve(true) });
  },
}));

import { holdTail, useDetachedSessionsStore } from "@/stores/detachedSessionsStore";
import { lastRequestAt, useLastRequestStore } from "@/stores/lastRequestStore";
import { useTabsStore } from "@/stores/tabsStore";

const flush = () => new Promise((r) => setTimeout(r, 0));
const pane = (tabId: string, sid: string) => ({ tabId, agentId: "alpha", label: "alpha", status: "ready", overrides: {}, session: { session_id: sid, working_dir: "/mock/alpha" } });

beforeEach(() => {
  reads.mockClear();
  useLastRequestStore.setState({ byKey: {} });
  useDetachedSessionsStore.setState({ lastLine: {} });
  useTabsStore.setState({ tabs: [pane("t1", "s1")] as never });
});

describe("I0044 - one reader of a session's transcript tail", () => {
  it("reads the sessions held in one tick in one call, and the pane's clock gets the newest request", async () => {
    const a = holdTail("s1", "/mock/alpha");
    const b = holdTail("s2", "/mock/beta");
    await flush();
    expect(reads).toHaveBeenCalledTimes(1);
    expect(reads.mock.calls[0]![0]).toEqual([["/mock/alpha", "s1"], ["/mock/beta", "s2"]]);
    expect(useDetachedSessionsStore.getState().lastLine.s2).toBe("last of s2");
    expect(lastRequestAt(useLastRequestStore.getState().byKey, "t1", "s1")).toBe(1_001);
    a();
    b();
  });

  it("reads again when the session's files change, not on a clock; a released session is not read", async () => {
    vi.useFakeTimers();
    try {
      const release = holdTail("s1", "/mock/alpha");
      await vi.advanceTimersByTimeAsync(0);
      reads.mockClear();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reads).not.toHaveBeenCalled(); // a minute at rest: no read
      rust.emit({ sessions: ["s1"], subagents: [] });
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toHaveBeenCalledTimes(1);
      release();
      await vi.advanceTimersByTimeAsync(20_000);
      reads.mockClear();
      rust.emit({ sessions: ["s1"], subagents: [] });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(reads).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
