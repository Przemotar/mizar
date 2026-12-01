// B691.3: the profiler's live IPC feed - the per-command summary, answered only while the profiler
// window asks; with no ask the main window observes nothing and sends nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const emitted: Array<[string, unknown]> = [];
let onWant: (() => void) | null = null;
vi.mock("@/lib/tauri", () => ({
  emitEvent: async (name: string, payload: unknown) => {
    emitted.push([name, payload]);
  },
  listenEvent: (_name: string, cb: () => void) => {
    onWant = cb;
    return () => {
      onWant = null;
    };
  },
}));

import { FEED_IDLE_MS, IPC_FEED, startIpcFeedResponder, summarizeIpc, type IpcFeedSummary } from "../profiler-ipc-feed";

describe("B691.3: the one-second summary", () => {
  it("per command its count, p50, p95 and max; the busiest first", () => {
    const times = new Map<string, number[]>([
      ["pty_send_keys", [3]],
      ["git_status_dir", Array.from({ length: 20 }, (_, i) => i + 1)],
      ["empty", []],
    ]);
    const s = summarizeIpc(times, 5_000, 1_000);
    expect(s).toEqual({
      at: 5_000,
      ms: 1_000,
      total: 21,
      commands: [
        { cmd: "git_status_dir", count: 20, p50: 10, p95: 19, max: 20 },
        { cmd: "pty_send_keys", count: 1, p50: 3, p95: 3, max: 3 },
      ],
    });
  });
});

describe("B691.3: answered only while the profiler asks", () => {
  let deliver: ((names: Array<[string, number]>) => void) | null = null;
  let observing = 0;
  beforeEach(() => {
    vi.useFakeTimers();
    emitted.length = 0;
    observing = 0;
    class FakeObserver {
      constructor(private cb: (list: { getEntries: () => Array<{ name: string; duration: number }> }) => void) {}
      observe() {
        observing++;
        deliver = (calls) => this.cb({ getEntries: () => calls.map(([cmd, duration]) => ({ name: `http://ipc.localhost/${cmd}`, duration })) });
      }
      disconnect() {
        observing--;
        deliver = null;
      }
    }
    vi.stubGlobal("PerformanceObserver", FakeObserver);
    vi.spyOn(performance, "clearResourceTimings").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("no ask: nothing observed, nothing sent", () => {
    const stop = startIpcFeedResponder();
    vi.advanceTimersByTime(10_000);
    expect(observing).toBe(0);
    expect(emitted).toEqual([]);
    stop();
  });

  it("each ask gets the calls since the last one; with no ask for a while it stops", () => {
    const stop = startIpcFeedResponder();
    onWant!();
    expect(observing).toBe(1);
    deliver!([["git_status_dir", 40], ["git_status_dir", 60], ["list_active_sessions", 5]]);
    vi.advanceTimersByTime(1_000);
    onWant!();
    const feed = emitted.filter(([n]) => n === IPC_FEED).map(([, p]) => p as IpcFeedSummary);
    expect(feed).toHaveLength(2);
    expect(feed[0]!.total).toBe(0);
    expect(feed[1]!.ms).toBe(1_000);
    expect(feed[1]!.commands.map((c) => [c.cmd, c.count, c.max])).toEqual([["git_status_dir", 2, 60], ["list_active_sessions", 1, 5]]);

    // the profiler closed: no ask, the observer goes and nothing more is sent
    vi.advanceTimersByTime(FEED_IDLE_MS + 1);
    expect(observing).toBe(0);
    const sent = emitted.length;
    vi.advanceTimersByTime(10_000);
    expect(emitted.length).toBe(sent);
    stop();
  });
});
