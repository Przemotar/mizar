// R38: replaceSession kept a subagent's whole transcript of events; it now keeps the newest
// MAX_EVENTS_PER_SESSION like appendEvent, and clearSession drops the key.
import { describe, it, expect } from "vitest";
import { useObservabilityStore, MAX_EVENTS_PER_SESSION } from "../observabilityStore";
import type { ObservabilityEvent } from "@/lib/tauri";

const ev = (i: number) => ({ kind: "tool_result", session_id: "subagent:a1", turn: i, timestamp: i, tool_use_id: `t${i}`, bytes: 1 }) as unknown as ObservabilityEvent;

describe("R38 - a replaced key is capped and can be dropped", () => {
  it("keeps the newest events only", () => {
    const events = Array.from({ length: MAX_EVENTS_PER_SESSION + 50 }, (_, i) => ev(i));
    useObservabilityStore.getState().replaceSession("subagent:a1", events);
    const kept = useObservabilityStore.getState().eventsBySession["subagent:a1"]!;
    expect(kept.length).toBe(MAX_EVENTS_PER_SESSION);
    expect(kept[0]!.turn).toBe(50);
  });
  it("clearSession drops the key", () => {
    useObservabilityStore.getState().clearSession("subagent:a1");
    expect(useObservabilityStore.getState().eventsBySession["subagent:a1"]).toBeUndefined();
  });
});
