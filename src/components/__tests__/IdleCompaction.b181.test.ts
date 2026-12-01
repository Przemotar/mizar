// @vitest-environment jsdom
//
// B181: Claude Code 2.1.299 compacts a 200K+ conversation left idle ~54 min. Its spinner made the
// pane busy, and the boundary record ended a "turn" nobody started: the finished sound, the amber
// "needs you" and a desktop toast, for a pane he had left an hour ago. An automatic compaction
// (mid-turn) rang the same sound early. Only `/compact`, which he typed, ends his turn.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { handleSystemEvent } from "@/components/stream-view/handle-system-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";
import { withTurnOwner } from "@/__tests__/helpers/turn-owner";
import { derivePaneState, usePaneActivityStore } from "@/stores/paneActivityStore";
import { turnSignal } from "@/components/stream-view/pane-machine";

const TAB = "t-b181";
const boundary = (trigger: string | null) => ({
  type: "system",
  subtype: "compact_boundary",
  content: "Conversation compacted",
  compactMetadata: trigger ? { trigger, preTokens: 212400, postTokens: 18900 } : {},
});

function ctxStub() {
  return withTurnOwner({
    tab: { tabId: TAB, session: { session_id: "s" } },
    sessionId: "s",
    appendSystemMsg: vi.fn(),
    setTurnState: vi.fn(),
    setPtyActivity: vi.fn(),
    setStuckTurn: vi.fn(),
    dispatchAuq: vi.fn(),
    setMessages: vi.fn(),
    compactCardIdRef: { current: null as string | null },
    turnInProgressRef: { current: true },
  });
}

const activity = () => usePaneActivityStore.getState().byTab[TAB]!;
const state = () => derivePaneState("ready", activity(), Date.now());

describe("B181: a compaction he did not ask for is not his turn ending", () => {
  let lastEnd = 0;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-14T08:00:00.000Z"));
    usePaneActivityStore.getState().clear(TAB);
    // his last turn ended, then he went away for 54 minutes
    turnSignal(TAB, { kind: "userInput", now: Date.now() });
    turnSignal(TAB, { kind: "transcriptRecord", record: "localCommand", now: Date.now() });
    lastEnd = activity().lastEndTurnTs;
    vi.advanceTimersByTime(54 * 60 * 1000);
    // "Compacting conversation…" on the screen: heartbeats
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
    vi.advanceTimersByTime(20_000);
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
    expect(state()).toBe("busy");
  });
  afterEach(() => vi.useRealTimers());

  it("idle: the pane stops working without announcing a finished turn", () => {
    const ctx = ctxStub();
    handleSystemEvent(ctx as unknown as StreamEventContext, boundary("idle") as never);
    vi.advanceTimersByTime(1000);
    expect(activity().lastEndTurnTs, "lastEndTurnTs is what rings the sound and lights needs-you").toBe(lastEnd);
    expect(state()).not.toBe("busy");
    expect(ctx.turnInProgressRef.current).toBe(false);
    expect(ctx.setMessages, "the card still opens").toHaveBeenCalled();
  });

  it("auto: no early end inside the turn either", () => {
    handleSystemEvent(ctxStub() as unknown as StreamEventContext, boundary("auto") as never);
    expect(activity().lastEndTurnTs).toBe(lastEnd);
  });

  it("manual /compact (or no trigger named) still ends his turn, as before", () => {
    handleSystemEvent(ctxStub() as unknown as StreamEventContext, boundary("manual") as never);
    expect(activity().lastEndTurnTs).toBeGreaterThan(lastEnd);
    const after = activity().lastEndTurnTs;
    vi.advanceTimersByTime(1000);
    handleSystemEvent(ctxStub() as unknown as StreamEventContext, boundary(null) as never);
    expect(activity().lastEndTurnTs).toBeGreaterThan(after);
  });
});
