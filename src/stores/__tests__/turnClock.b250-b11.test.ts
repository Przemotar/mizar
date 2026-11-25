// B250 B11 (QA run C35): 23 s into a turn the header read "working 0:01", because a message queued
// into the running turn restarted the turn's clock. A mid-turn send is not a new turn.

import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { paneSignal } from "@/lib/pane-signal";
import { turnSignal } from "@/components/stream-view/pane-machine";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-19T12:00:00Z"));
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {}, startupDialogByTab: {} });
});
afterEach(() => vi.useRealTimers());

const age = () => {
  const s = usePaneActivityStore.getState();
  return paneSignal("ready", s.byTab.t, false, Date.now()).ageMs;
};

describe("B11 the working clock", () => {
  it("keeps the turn's start when a message goes into the running turn", () => {
    turnSignal("t", { kind: "userInput", now: Date.now() });
    turnSignal("t", { kind: "heartbeat", now: Date.now() });
    vi.advanceTimersByTime(23_000);
    turnSignal("t", { kind: "userInput", midTurn: true, now: Date.now() });
    turnSignal("t", { kind: "heartbeat", now: Date.now() });
    expect(age()).toBe(23_000);
  });

  it("a new turn after the end starts a new clock", () => {
    turnSignal("t", { kind: "userInput", now: Date.now() });
    vi.advanceTimersByTime(5_000);
    turnSignal("t", { kind: "transcriptRecord", record: "localCommand", now: Date.now() });
    vi.advanceTimersByTime(5_000);
    turnSignal("t", { kind: "userInput", midTurn: true, now: Date.now() });
    turnSignal("t", { kind: "heartbeat", now: Date.now() });
    expect(age()).toBe(0);
  });
});
