// Coverage for queueStore — the per-tab prompt queue (compose while Claude is mid-response,
// ship sequentially). Pure Zustand state, no IPC / no localStorage, so it tests directly.

import { describe, it, expect, beforeEach } from "vitest";
import { useQueueStore } from "@/stores/queueStore";

beforeEach(() => {
  useQueueStore.setState({ byTab: {} });
});

describe("queueStore", () => {
  it("push appends FIFO and assigns an id + queuedAt", () => {
    const q = useQueueStore.getState();
    q.push("a", "first");
    q.push("a", "second");
    const items = useQueueStore.getState().get("a");
    expect(items.map((i) => i.text)).toEqual(["first", "second"]);
    expect(items[0]!.id).toBeTruthy();
    expect(items[0]!.queuedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("push trims whitespace and ignores empty / whitespace-only text", () => {
    const q = useQueueStore.getState();
    q.push("a", "  spaced  ");
    q.push("a", "   ");
    q.push("a", "");
    const items = useQueueStore.getState().get("a");
    expect(items).toHaveLength(1);
    expect(items[0]!.text).toBe("spaced");
  });

  it("push isolates queues by tabId", () => {
    const q = useQueueStore.getState();
    q.push("a", "for-a");
    q.push("b", "for-b");
    expect(useQueueStore.getState().get("a").map((i) => i.text)).toEqual(["for-a"]);
    expect(useQueueStore.getState().get("b").map((i) => i.text)).toEqual(["for-b"]);
  });

  it("remove drops the matching id and leaves the rest", () => {
    const q = useQueueStore.getState();
    q.push("a", "one");
    q.push("a", "two");
    const id = useQueueStore.getState().get("a")[0]!.id;
    q.remove("a", id);
    expect(useQueueStore.getState().get("a").map((i) => i.text)).toEqual(["two"]);
  });

  it("shift returns and removes the head FIFO until empty", () => {
    const q = useQueueStore.getState();
    q.push("a", "one");
    q.push("a", "two");
    expect(q.shift("a")?.text).toBe("one");
    expect(q.shift("a")?.text).toBe("two");
    expect(q.shift("a")).toBeNull();
    expect(useQueueStore.getState().get("a")).toHaveLength(0);
  });

  it("shift on an empty / unknown tab returns null", () => {
    expect(useQueueStore.getState().shift("ghost")).toBeNull();
  });

  it("clearTab removes the tab's queue and is a no-op for an unknown tab", () => {
    const q = useQueueStore.getState();
    q.push("a", "one");
    q.push("b", "keep");
    q.clearTab("a");
    expect(useQueueStore.getState().get("a")).toHaveLength(0);
    expect(useQueueStore.getState().get("b")).toHaveLength(1);
    // no-op path (tab not present) must not throw or disturb others
    q.clearTab("ghost");
    expect(useQueueStore.getState().get("b")).toHaveLength(1);
  });

  it("get returns an empty array for an unknown tab", () => {
    expect(useQueueStore.getState().get("nope")).toEqual([]);
  });

  it("assigns unique ids across pushes", () => {
    const q = useQueueStore.getState();
    q.push("a", "one");
    q.push("a", "two");
    q.push("b", "three");
    const ids = [
      ...useQueueStore.getState().get("a").map((i) => i.id),
      ...useQueueStore.getState().get("b").map((i) => i.id),
    ];
    expect(new Set(ids).size).toBe(ids.length);
  });
});

// ---------------------------------------------------------------------------
// T1419 #20 (s701) — the ghost "C". Session-bound queue items.
//
// The per-tab queue is keyed by tabId, so it OUTLIVES a session restart inside that tab. On
// 2026-07-13 a half-typed greeting queued against a live session auto-fired into the NEXT session
// spawned in the same tab, arriving as its first user message (transcript 9d7ec914, USER[0]='C').
//
// Invariant: a queued prompt belongs to the SESSION it was composed against. It may never be
// delivered to a different one — and never silently binned either (dropForeign RETURNS the orphans
// so the UI hands the text back). The guard sits at the SEND side on purpose: "clear the queue on
// spawn" would have to be repeated in every restart path (palette · pane · model-picker · resume ·
// adopt), and the next path added would reopen the bug — exactly how the `-p` billing leak happened.
// ---------------------------------------------------------------------------
describe("queueStore — session-bound items (T1419 #20)", () => {
  beforeEach(() => {
    useQueueStore.setState({ byTab: {} });
  });

  it("tags a pushed item with the session it was composed against", () => {
    useQueueStore.getState().push("tab-1", "Hi", "session-A");
    expect(useQueueStore.getState().get("tab-1")[0]).toMatchObject({
      text: "Hi",
      sessionId: "session-A",
    });
  });

  it("treats a push with no session as belonging to the tab's first session (compose-while-spawning)", () => {
    useQueueStore.getState().push("tab-1", "start with X");
    expect(useQueueStore.getState().get("tab-1")[0].sessionId).toBeNull();
    // A null-tagged item is NOT foreign to the session that eventually lands — that's the feature.
    expect(useQueueStore.getState().dropForeign("tab-1", "session-A")).toEqual([]);
    expect(useQueueStore.getState().get("tab-1")).toHaveLength(1);
  });

  it("THE GHOST: drops a prompt composed for the OLD session when a new one lands in the tab", () => {
    useQueueStore.getState().push("tab-1", "Hi", "session-A"); // typed at the old session
    // …tab restarts; same tabId, brand-new session.
    const orphaned = useQueueStore.getState().dropForeign("tab-1", "session-B");
    expect(orphaned.map((q) => q.text)).toEqual(["Hi"]); // handed back, not fired
    expect(useQueueStore.getState().get("tab-1")).toHaveLength(0); // never reaches session-B
  });

  it("keeps items belonging to the current session and drops only the foreign ones", () => {
    const q = useQueueStore.getState();
    q.push("tab-1", "old", "session-A");
    q.push("tab-1", "current", "session-B");
    q.push("tab-1", "pre-session", null);
    const orphaned = useQueueStore.getState().dropForeign("tab-1", "session-B");
    expect(orphaned.map((i) => i.text)).toEqual(["old"]);
    expect(useQueueStore.getState().get("tab-1").map((i) => i.text)).toEqual([
      "current",
      "pre-session",
    ]);
  });

  it("is a no-op (no needless state write) when nothing is foreign", () => {
    useQueueStore.getState().push("tab-1", "current", "session-B");
    const before = useQueueStore.getState().byTab;
    expect(useQueueStore.getState().dropForeign("tab-1", "session-B")).toEqual([]);
    expect(useQueueStore.getState().byTab).toBe(before); // same reference → no re-render churn
  });

  it("does not touch other tabs' queues", () => {
    const q = useQueueStore.getState();
    q.push("tab-1", "a", "session-A");
    q.push("tab-2", "b", "session-A");
    useQueueStore.getState().dropForeign("tab-1", "session-B");
    expect(useQueueStore.getState().get("tab-2")).toHaveLength(1);
  });
});
