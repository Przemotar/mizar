// Coverage for observabilityStore — the skills/files trace cache + display selector.
// Load-bearing logic: appendEvent's defensive timestamp sort, getDisplayEvents' three filter
// modes (active / all / specific session), clearSession, and refreshFromBackend's group-by-session.
// getObservabilityLog (Tauri IPC) is mocked; the store logic is exercised in isolation.

import { describe, it, expect, beforeEach, vi } from "vitest";

const getObservabilityLog = vi.fn();
vi.mock("@/lib/tauri", () => ({
  getObservabilityLog: (...args: unknown[]) => getObservabilityLog(...args),
}));

import { useObservabilityStore, MAX_EVENTS_PER_SESSION } from "@/stores/observabilityStore";

// Minimal shape the store actually reads (session_id + timestamp).
const ev = (session_id: string, timestamp: number) =>
  ({ session_id, timestamp }) as never;

beforeEach(() => {
  getObservabilityLog.mockReset();
  useObservabilityStore.setState({
    eventsBySession: {},
    activeFilter: "active",
    activeSessionId: null,
  });
});

describe("observabilityStore — appendEvent", () => {
  it("appends and keeps each session sorted by timestamp ascending", () => {
    const { appendEvent } = useObservabilityStore.getState();
    appendEvent(ev("s1", 30));
    appendEvent(ev("s1", 10));
    appendEvent(ev("s1", 20));
    const stamps = useObservabilityStore.getState().eventsBySession["s1"]!.map((e) => e.timestamp);
    expect(stamps).toEqual([10, 20, 30]);
  });

  it("isolates events per session_id", () => {
    const { appendEvent } = useObservabilityStore.getState();
    appendEvent(ev("s1", 1));
    appendEvent(ev("s2", 1));
    const m = useObservabilityStore.getState().eventsBySession;
    expect(m["s1"]).toHaveLength(1);
    expect(m["s2"]).toHaveLength(1);
  });

  it("FIFO-caps a session at MAX_EVENTS_PER_SESSION (drops oldest, keeps newest)", () => {
    const { appendEvent } = useObservabilityStore.getState();
    for (let i = 1; i <= MAX_EVENTS_PER_SESSION + 50; i++) appendEvent(ev("s1", i));
    const arr = useObservabilityStore.getState().eventsBySession["s1"]!;
    expect(arr).toHaveLength(MAX_EVENTS_PER_SESSION);
    // Oldest 50 dropped → newest retained (timestamps 51..1050).
    expect(arr[0]!.timestamp).toBe(51);
    expect(arr[arr.length - 1]!.timestamp).toBe(MAX_EVENTS_PER_SESSION + 50);
  });
});

describe("observabilityStore — getDisplayEvents filter modes", () => {
  beforeEach(() => {
    useObservabilityStore.setState({
      eventsBySession: {
        s1: [ev("s1", 1), ev("s1", 3)],
        s2: [ev("s2", 2)],
      },
    });
  });

  it("'active' returns the active session's events (and [] when none active)", () => {
    useObservabilityStore.setState({ activeFilter: "active", activeSessionId: "s1" });
    expect(useObservabilityStore.getState().getDisplayEvents().map((e) => e.timestamp)).toEqual([1, 3]);
    useObservabilityStore.setState({ activeSessionId: null });
    expect(useObservabilityStore.getState().getDisplayEvents()).toEqual([]);
  });

  it("'all' flattens every session sorted by timestamp", () => {
    useObservabilityStore.setState({ activeFilter: "all" });
    expect(useObservabilityStore.getState().getDisplayEvents().map((e) => e.timestamp)).toEqual([1, 2, 3]);
  });

  it("a specific session_id filter returns that session ([] for unknown)", () => {
    useObservabilityStore.setState({ activeFilter: "s2" });
    expect(useObservabilityStore.getState().getDisplayEvents().map((e) => e.timestamp)).toEqual([2]);
    useObservabilityStore.setState({ activeFilter: "ghost" });
    expect(useObservabilityStore.getState().getDisplayEvents()).toEqual([]);
  });
});

describe("observabilityStore — clearSession + refreshFromBackend", () => {
  it("clearSession drops one session and leaves the rest", () => {
    useObservabilityStore.setState({ eventsBySession: { s1: [ev("s1", 1)], s2: [ev("s2", 1)] } });
    useObservabilityStore.getState().clearSession("s1");
    const m = useObservabilityStore.getState().eventsBySession;
    expect(m["s1"]).toBeUndefined();
    expect(m["s2"]).toHaveLength(1);
  });

  it("refreshFromBackend(sessionId) replaces just that session's events", async () => {
    getObservabilityLog.mockResolvedValueOnce([ev("s1", 5), ev("s1", 6)]);
    await useObservabilityStore.getState().refreshFromBackend("s1");
    expect(getObservabilityLog).toHaveBeenCalledWith("s1");
    expect(useObservabilityStore.getState().eventsBySession["s1"]).toHaveLength(2);
  });

  it("refreshFromBackend() with no id groups all events by session_id", async () => {
    getObservabilityLog.mockResolvedValueOnce([ev("s1", 1), ev("s2", 1), ev("s1", 2)]);
    await useObservabilityStore.getState().refreshFromBackend();
    const m = useObservabilityStore.getState().eventsBySession;
    expect(m["s1"]).toHaveLength(2);
    expect(m["s2"]).toHaveLength(1);
  });

  it("refreshFromBackend swallows backend errors (cache unchanged)", async () => {
    useObservabilityStore.setState({ eventsBySession: { s1: [ev("s1", 1)] } });
    getObservabilityLog.mockRejectedValueOnce(new Error("backend down"));
    await useObservabilityStore.getState().refreshFromBackend("s1");
    // Prior cache survives a failed refresh (no throw).
    expect(useObservabilityStore.getState().eventsBySession["s1"]).toHaveLength(1);
  });
});
