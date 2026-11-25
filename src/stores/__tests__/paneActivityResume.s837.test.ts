// s837 points 21 / 19 — the pane state restored after `--resume`.
//
// The owner's session 837 was resumed twice on 2026-09-15; both times the first composer message
// went to the QUEUE instead of out. The gate is `derivePaneState`, and it had no way to know the
// history it was resumed onto: `lastEndTurnTs` starts at 0 in a freshly started launcher, so the
// FIRST activity heartbeat — which after a resume comes from Claude Code repainting the restored
// conversation — reads as "a turn is in progress" and pins the pane busy for the 10-minute cap.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { derivePaneState, usePaneActivityStore } from "@/stores/paneActivityStore";
import { RESUME_SETTLE_MS } from "@/lib/session-machine";
import { mergeAgentReports, type AgentReport } from "@/lib/subagent-list";
import { turnSignal } from "@/components/stream-view/pane-machine";

const TAB = "tab-s837";

function state(now = Date.now()) {
  return derivePaneState("ready", usePaneActivityStore.getState().byTab[TAB], now);
}

describe("resume restoration (s837 cluster)", () => {
  beforeEach(() => {
    usePaneActivityStore.getState().clear(TAB);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-15T08:12:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("a history whose last turn is CLOSED comes back ready, and the repaint does not make it busy", () => {
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: true, now: Date.now() });
    expect(state()).toBe("ready");
    // Claude Code repaints the restored conversation: heartbeats off the buffer, no turn.
    vi.advanceTimersByTime(200);
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
    expect(state()).toBe("ready");
  });

  it("the settle window ends, and real activity is busy again", () => {
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: true, now: Date.now() });
    vi.advanceTimersByTime(200); // the repaint heartbeat lands after the restore, as it does live
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
    // B337: the repaint inside the window is not left behind as a started turn...
    vi.advanceTimersByTime(RESUME_SETTLE_MS);
    expect(state()).toBe("ready");
    // ...and activity after it is busy again.
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
    expect(state()).toBe("busy");
  });

  it("the operator's own send closes the window immediately (his turn IS real)", () => {
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: true, now: Date.now() });
    vi.advanceTimersByTime(200);
    turnSignal(TAB, { kind: "userInput", now: Date.now() });
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
    expect(state()).toBe("busy");
  });

  it("a history that stops MID-turn is restored busy — no settle window", () => {
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: false, now: Date.now() });
    expect(state()).toBe("busy");
  });

  it("restored reports fill in the agents the rendered window cannot see (point 19)", () => {
    const restored = new Map<string, AgentReport>([
      ["a3a090d79b5c5d135", { status: "completed", outcome: "finished", atMs: 1 }],
      ["ac500f20648370a1f", { status: "completed", outcome: "finished", atMs: 2 }],
    ]);
    const fromWindow = new Map<string, AgentReport>([
      ["ac500f20648370a1f", { status: "failed", outcome: "failed", atMs: 9 }],
    ]);
    const merged = mergeAgentReports(restored, fromWindow);
    expect(merged.size).toBe(2);
    // The live window is the newer record for an agent both know.
    expect(merged.get("ac500f20648370a1f")?.outcome).toBe("failed");
    expect(merged.get("a3a090d79b5c5d135")?.outcome).toBe("finished");
  });
});
