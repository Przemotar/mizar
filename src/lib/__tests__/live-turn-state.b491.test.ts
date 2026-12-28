// @vitest-environment jsdom
// B491 (frame-by-frame run against Claude Code 2.1.319's own screen): the live turn state. The
// fixtures are neutral copies of the measured SHAPES (a turn that waits for two background agents,
// a monitor ticking, a foreground shell command), not the run's text.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { registerScreenReader } from "../pty-screen-registry";
import { handleStreamEvent } from "@/components/stream-view/handle-stream-event";
import type { StreamEventContext, TurnState } from "@/components/stream-view/event-context";
import { turnSignal } from "@/components/stream-view/pane-machine";
import { withTurnOwner } from "@/__tests__/helpers/turn-owner";
import { derivePaneState, usePaneActivityStore, waitingForAgents } from "@/stores/paneActivityStore";
import { agentsWaitScreen, screenHeldElsewhere, useTurnWatchdog } from "@/components/stream-view/use-turn-watchdog";
import { renderHook } from "@testing-library/react";
import { useActivityLineStore } from "@/stores/activityLineStore";
import { attentionState } from "../attention-state";
import { activityLine } from "../activity-line";
import { ccDoneLine, formatStamp, subTurnEnd } from "../turn-duration";
import { ACTION_HOLD_MS, ccDetailOrder, dropFinishedActivity, extractStatus, extractStatusFromLines, forgetFinishedActivity, mergeStatusFrame, type PtyStatus } from "../pty-activity";

// B714: the clock is pinned for the whole file (timers stay real): the offsets below are read from
// Date.now() statement by statement, and under load the clock moved between two reads of one step.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

const TAB = "tab-b491";
const SID = "sid-b491";
const box = ["─".repeat(40), "❯ ", "─".repeat(40), "  ⏸ manual mode on · 1 shell, 1 monitor"];

function harness() {
  const messages = { current: [] as Array<{ role: string; contentBlocks: Array<{ type: string; text?: string }> }> };
  let turn: TurnState = { inProgress: true, startedAt: Date.now() - 40_000, lastUsage: null };
  let pty: PtyStatus | null = null;
  const ref = <T,>(current: T) => ({ current });
  const ctx = {
    tab: { tabId: TAB, session: { working_dir: "/mock/alpha" } },
    sessionId: SID,
    setMessages: (f: (prev: unknown[]) => unknown[]) => {
      messages.current = f(messages.current) as typeof messages.current;
    },
    setSpinnerPhase: () => {},
    setTurnState: (f: TurnState | ((p: TurnState) => TurnState)) => {
      turn = typeof f === "function" ? f(turn) : f;
    },
    setPtyActivity: (f: PtyStatus | null | ((p: PtyStatus | null) => PtyStatus | null)) => {
      pty = typeof f === "function" ? f(pty) : f;
    },
    dispatchAuq: () => {},
    appendSystemMsg: (text: string) => {
      messages.current = [...messages.current, { role: "system", contentBlocks: [{ type: "system", text }] }];
    },
    partialBuffer: ref(new Map()),
    pendingSkillBodyRef: ref(null),
    compactCardIdRef: ref(null),
    turnStartedAtRef: ref<number | null>(null),
  } as unknown as StreamEventContext;
  // his send opened the turn 40 s ago, through the pane's turn owner (B410 stage 2)
  withTurnOwner(ctx);
  turnSignal(TAB, { kind: "localSend", now: Date.now() - 40_000 });
  const doneLines = () =>
    messages.current
      .filter((m) => m.role === "system")
      .map((m) => m.contentBlocks[0]?.text ?? "");
  return { ctx, doneLines, turn: () => turn, pty: () => pty, setPty: (p: PtyStatus | null) => (pty = p) };
}

const header = () =>
  attentionState({
    status: "ready",
    activity: usePaneActivityStore.getState().byTab[TAB],
    menuOpen: false,
    seenAt: 0,
    now: Date.now(),
  });

describe("B491 a turn that waits for background agents", () => {
  let unregister: (() => void) | null = null;
  beforeEach(() => {
    usePaneActivityStore.getState().clear(TAB);
    useActivityLineStore.getState().clearTab(TAB);
    // he sent the prompt 40 s ago; two subagents and a shell run in the background
    turnSignal(TAB, { kind: "userInput", now: Date.now() });
    usePaneActivityStore.setState((s) => ({
      byTab: { ...s.byTab, [TAB]: { ...s.byTab[TAB]!, lastUserInputTs: Date.now() - 40_000, lastActivityTs: Date.now() } },
    }));
    usePaneActivityStore.getState().setBackgroundRunning(TAB, 3, 2);
  });
  afterEach(() => {
    unregister?.();
    unregister = null;
  });

  it("reads the pending count off the synthesized result", () => {
    expect(subTurnEnd({ type: "result", pending_background_agents: 2 })).toBe(2);
    expect(subTurnEnd({ type: "result", pending_background_agents: 0 })).toBe(0);
    expect(subTurnEnd({ type: "result", duration_ms: 5000 })).toBe(0);
  });

  it("draws no done line and keeps the turn running while agents are pending; one line at the end", () => {
    const lines = ["❯ go", "", "● Waiting on them.", "", "✻ Waiting for 2 background agents to finish", "", "✢ Pondering… (running UserPromptSubmit hook · 0s)", "", ...box];
    unregister = registerScreenReader(SID, () => ({ lines, dimRows: lines.map(() => false) }));
    const h = harness();
    // three sub-turns end while the agents run (the run drew "Forged for 41s", "Whisked for 6s", ...)
    for (const ms of [41_000, 6_000, 6_000]) {
      handleStreamEvent(h.ctx, { type: "result", duration_ms: ms, pending_background_agents: 2 } as never);
    }
    // B585 (7): no done line of the turn; Claude Code's waiting row stands there, once
    expect(h.doneLines()).toEqual(["✻ Waiting for 2 background agents to finish"]);
    expect(h.turn().inProgress).toBe(true);
    // the header: its own words, on the clock of his send - not "subagent 0:00 · you can write"
    const st = header();
    expect(st.kind).toBe("working");
    expect(st.label).toMatch(/^waiting for 2 subagents 0:(39|40|41)$/);
    expect(waitingForAgents(usePaneActivityStore.getState().byTab[TAB])).toBe(true);
    // the last sub-turn: nothing pending, the whole turn's duration, CC's jobs tail kept
    lines.splice(4, 3, "● Finished.", "", "✻ Baked for 59s · done 7:45 PM · 1 shell, 1 monitor still running");
    handleStreamEvent(h.ctx, { type: "result", duration_ms: 59_200 } as never);
    expect(h.doneLines()).toHaveLength(2);
    expect(h.doneLines()[1]).toMatch(/^✻ Baked for 59s · done .+ · 1 shell, 1 monitor still running$/);
    expect(h.turn().inProgress).toBe(false);
    // the final result cleared the wait
    expect(waitingForAgents(usePaneActivityStore.getState().byTab[TAB])).toBe(false);
  });

  it("B927: a turn-end record read days late says when the turn ended, not when it was read", () => {
    const h = harness();
    const ended = Date.now() - 5 * 24 * 3600_000;
    handleStreamEvent(h.ctx, { type: "result", duration_ms: 29_000, timestamp: new Date(ended).toISOString() } as never);
    expect(h.doneLines()).toHaveLength(1);
    expect(h.doneLines()[0]).toContain(` · done ${formatStamp(ended)}`);
  });

  it("a wait longer than 10 minutes (a static screen, no heartbeat) stays waiting", () => {
    const h = harness();
    handleStreamEvent(h.ctx, { type: "result", duration_ms: 41_000, pending_background_agents: 2 } as never);
    const act = usePaneActivityStore.getState().byTab[TAB];
    const later = Date.now() + 12 * 60_000;
    expect(derivePaneState("ready", act, later)).toBe("busy");
    vi.useFakeTimers();
    try {
      vi.setSystemTime(later);
      expect(header().label).toMatch(/^waiting for 2 subagents 12:/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an interrupt or a quiet end clears the wait; the screen tells when it is gone", () => {
    const h = harness();
    handleStreamEvent(h.ctx, { type: "result", duration_ms: 41_000, pending_background_agents: 1 } as never);
    turnSignal(TAB, { kind: "transcriptRecord", record: "localCommand", now: Date.now() }); // the interrupt's confirmation, the screen fallback
    expect(waitingForAgents(usePaneActivityStore.getState().byTab[TAB])).toBe(false);
    turnSignal(TAB, { kind: "waitingAgents", n: 1, now: Date.now() });
    turnSignal(TAB, { kind: "externalEnd", how: "agentsGone", now: Date.now() });
    expect(waitingForAgents(usePaneActivityStore.getState().byTab[TAB])).toBe(false);
    // Esc in the terminal: Claude Code's waiting row and its spinner are gone
    expect(agentsWaitScreen(["● ok", "", "✻ Waiting for 2 background agents to finish", "", ...box])).toBe("waiting-row");
    expect(agentsWaitScreen(["● ok", "", "✢ Pondering… (4s · thinking)", "  ⎿  Tip: Use /theme to change the color theme", "", ...box])).toBe("sub-turn");
    expect(agentsWaitScreen(["● ok", "", "  ⎿  Interrupted · What should Claude do instead?", "", ...box])).toBe("gone");
    expect(agentsWaitScreen(null)).toBe("unknown");
    expect(agentsWaitScreen(["", ""])).toBe("unknown");
  });

  it("reads only the bottom: history rows above do not keep the wait alive (review 7)", () => {
    // the waiting row and an activity row stay in the history after Esc
    const after = ["✻ Waiting for 2 background agents to finish", "", "● Reading 2 files…", "", "● ok, stopping.", "", ...box];
    expect(agentsWaitScreen(after)).toBe("gone");
    // a drive in the agents list / a subagent's view, a menu: no prompt box, nothing to read
    expect(agentsWaitScreen(["  ● main", "  ◯ general-purpose  Run the checks", "", "  ↑/↓ to select · Enter to view"])).toBe("unknown");
    expect(screenHeldElsewhere({ driving: true, menuOpen: false, viewOpen: false })).toBe(true);
    expect(screenHeldElsewhere({ driving: false, menuOpen: false, viewOpen: true })).toBe(true);
    expect(screenHeldElsewhere({ driving: false, menuOpen: false, viewOpen: false })).toBe(false);
  });

  it("the watchdog ends a wait the screen no longer shows, quietly; not while something holds the screen", () => {
    vi.useFakeTimers();
    let lines: string[] = ["● ok", "", "  ⎿  Interrupted · What should Claude do instead?", "", ...box];
    const off = registerScreenReader(SID, () => ({ lines, dimRows: lines.map(() => false) }));
    try {
      turnSignal(TAB, { kind: "waitingAgents", n: 2, now: Date.now() });
      const endBefore = usePaneActivityStore.getState().byTab[TAB]!.lastEndTurnTs;
      const ref = <T,>(current: T) => ({ current });
      const args = {
        tab: { tabId: TAB } as never,
        sessionId: SID,
        appendSystemMsg: vi.fn(),
        setTurnState: vi.fn(),
        setStuckTurn: vi.fn(),
        setPtyActivity: vi.fn(),
        lastStreamTsRef: ref(Date.now()),
        turnInProgressRef: ref(true),
        interruptPendingRef: ref(false),
        interruptSentAtRef: ref(0),
        quietExpectedRef: ref(false),
        screenHeldRef: ref(false),
      };
      // a menu holds the screen: the "gone" readings say nothing (review 2)
      usePaneActivityStore.getState().setMenuOpen(TAB, true);
      const hook = renderHook(() => useTurnWatchdog(args));
      vi.advanceTimersByTime(9_100);
      expect(waitingForAgents(usePaneActivityStore.getState().byTab[TAB])).toBe(true);
      usePaneActivityStore.getState().setMenuOpen(TAB, false);
      vi.advanceTimersByTime(6_100);
      const act = usePaneActivityStore.getState().byTab[TAB]!;
      expect(waitingForAgents(act)).toBe(false);
      // ended without announcing a finished turn (review 3): no new lastEndTurnTs, no system text
      expect(act.lastEndTurnTs).toBe(endBefore);
      expect(args.appendSystemMsg).not.toHaveBeenCalled();
      hook.unmount();
      lines = [];
    } finally {
      off();
      vi.useRealTimers();
    }
  });

  it("the sidebar / dock line leads with the agents while it waits", () => {
    const h = harness();
    handleStreamEvent(h.ctx, {
      type: "assistant",
      timestamp: new Date().toISOString(),
      message: { id: "m0", role: "assistant", content: [{ type: "tool_use", id: "tu-a", name: "Agent", input: { description: "Run the checks" } }] },
    } as never);
    handleStreamEvent(h.ctx, { type: "user", timestamp: new Date().toISOString(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu-a", content: "started" }] } } as never);
    handleStreamEvent(h.ctx, { type: "result", duration_ms: 41_000, pending_background_agents: 2 } as never);
    const line = activityLine(header(), usePaneActivityStore.getState().byTab[TAB], useActivityLineStore.getState().byTab[TAB]);
    expect(line?.lead).toBe("2 subagents ·");
    expect(line?.tool).toBe("Agent");
  });

  it("a normal turn with a leftover agent says what it does itself (review 5)", () => {
    usePaneActivityStore.getState().setBackgroundRunning(TAB, 1, 1);
    const h = harness();
    handleStreamEvent(h.ctx, {
      type: "assistant",
      timestamp: new Date().toISOString(),
      message: { id: "m5", role: "assistant", content: [{ type: "tool_use", id: "tu-5", name: "Bash", input: { command: "pnpm test" } }] },
    } as never);
    handleStreamEvent(h.ctx, { type: "user", timestamp: new Date().toISOString(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu-5", content: "ok" }] } } as never);
    const line = activityLine(header(), usePaneActivityStore.getState().byTab[TAB], useActivityLineStore.getState().byTab[TAB]);
    expect(line?.lead).toBeUndefined();
    expect(line?.text).toMatch(/thinking/);
  });

  it("a sub-turn running inside the wait reads as working, the agents noted (review 6)", () => {
    const h = harness();
    handleStreamEvent(h.ctx, { type: "result", duration_ms: 41_000, pending_background_agents: 2 } as never);
    expect(header().label).toMatch(/^waiting for 2 subagents/);
    turnSignal(TAB, { kind: "screenLive", now: Date.now() }); // the sub-turn's spinner moves
    expect(header().label).toMatch(/^working 0:\d\d · 2 subagents$/);
  });

  it("a turn a notification began after the end runs on its own clock (not 'your turn · 0s')", () => {
    const h = harness();
    handleStreamEvent(h.ctx, { type: "result", duration_ms: 59_000 } as never);
    usePaneActivityStore.getState().setBackgroundRunning(TAB, 1, 0);
    expect(header().kind).not.toBe("working");
    usePaneActivityStore.setState((s) => ({ byTab: { ...s.byTab, [TAB]: { ...s.byTab[TAB]!, lastEndTurnTs: Date.now() - 5_000, lastActivityTs: Date.now() - 5_000 } } }));
    const at = Date.now() - 2_000;
    handleStreamEvent(h.ctx, {
      type: "user",
      origin: { kind: "task-notification" },
      timestamp: new Date(at).toISOString(),
      message: { role: "user", content: [{ type: "text", text: "<task-notification>tick</task-notification>" }] },
    } as never);
    // the record alone runs no model turn: it holds nothing (review 5)
    expect(header().kind).not.toBe("working");
    turnSignal(TAB, { kind: "screenLive", now: Date.now() }); // the spinner's beat
    const st = header();
    expect(st.kind).toBe("working");
    // ~2 s since the record; a loaded machine (the full suite) adds seconds, never the 59 s turn's
    expect(st.label).toMatch(/^working 0:0[0-9]$/);
  });

  it("the clock does not depend on whether the spinner beat or the record came first", () => {
    const h = harness();
    handleStreamEvent(h.ctx, { type: "result", duration_ms: 59_000 } as never);
    usePaneActivityStore.getState().setBackgroundRunning(TAB, 0, 0);
    // the turn ended a few seconds ago; then the spinner beat comes before the record
    usePaneActivityStore.setState((s) => ({ byTab: { ...s.byTab, [TAB]: { ...s.byTab[TAB]!, lastEndTurnTs: Date.now() - 5_000, lastActivityTs: Date.now() - 5_000 } } }));
    turnSignal(TAB, { kind: "screenLive", now: Date.now() });
    expect(header().label).toBe("working");
    handleStreamEvent(h.ctx, {
      type: "user",
      origin: { kind: "task-notification" },
      timestamp: new Date(Date.now() - 3_000).toISOString(),
      message: { role: "user", content: [{ type: "text", text: "<task-notification>tick</task-notification>" }] },
    } as never);
    expect(header().label).toMatch(/^working 0:0[0-4]$/);
  });
});

describe("B491 the activity line and the live sentence end with the tool", () => {
  beforeEach(() => {
    usePaneActivityStore.getState().clear(TAB);
    useActivityLineStore.getState().clearTab(TAB);
    turnSignal(TAB, { kind: "userInput", now: Date.now() });
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
  });

  it("names the running tool, then thinking once its result landed", () => {
    const h = harness();
    handleStreamEvent(h.ctx, {
      type: "assistant",
      timestamp: new Date().toISOString(),
      message: { id: "m1", role: "assistant", content: [{ type: "tool_use", id: "tu-1", name: "Bash", input: { command: "seq 1 3 && sleep 4" } }] },
    } as never);
    const line = () => activityLine(header(), usePaneActivityStore.getState().byTab[TAB], useActivityLineStore.getState().byTab[TAB]);
    expect(line()?.tool).toBe("Bash");
    h.setPty({ verb: "Pondering", detail: "30s · ↓ 1.2k tokens", activity: "Counting to three · 5s", activityDetail: "$ seq 1 3 && sleep 4 (5s · 4 lines)", activitySentence: true, activitySeenAt: Date.now() });
    handleStreamEvent(h.ctx, {
      type: "user",
      timestamp: new Date().toISOString(),
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu-1", content: "1\n2\n3" }] },
    } as never);
    expect(line()?.tool).toBeUndefined();
    expect(line()?.text).toMatch(/thinking/);
    // the held sentence went with the result
    expect(h.pty()?.activity ?? null).toBeNull();
  });

  it("does not take the finished sentence back from a late frame, but takes a new one", () => {
    const held: PtyStatus = { verb: "Pondering", detail: "33s · ↓ 1.2k tokens", activity: "Counting to three · 5s", activityDetail: "$ seq", activitySentence: true, activitySeenAt: 1 };
    const dropped = dropFinishedActivity(held);
    const late = mergeStatusFrame(dropped, { verb: "Pondering", detail: "34s · ↓ 1.2k tokens", activity: "Counting to three · 6s", activityDetail: "$ seq", activitySentence: true }, 10);
    expect(late?.activity ?? null).toBeNull();
    const next = mergeStatusFrame(late, { verb: "Pondering", detail: "35s · ↓ 1.2k tokens", activity: "Listing the files · 1s", activityDetail: "$ ls", activitySentence: true }, 20);
    expect(next?.activity).toBe("Listing the files · 1s");
  });

  it("the same sentence comes back for a new tool, or once the hold has passed", () => {
    const held: PtyStatus = { verb: "Pondering", detail: "33s · ↓ 1k tokens", activity: "Running the tests · 9s", activityDetail: "$ pnpm test", activitySentence: true, activitySeenAt: 1 };
    const frame = (n: number): PtyStatus => ({ verb: "Pondering", detail: "40s · ↓ 1k tokens", activity: "Running the tests · " + n + "s", activityDetail: "$ pnpm test", activitySentence: true });
    const dropped = dropFinishedActivity(held, 1_000);
    // a new tool_use id: its sentence is its own, worded the same or not
    expect(mergeStatusFrame(forgetFinishedActivity(dropped), frame(1), 1_500)?.activity).toBe("Running the tests · 1s");
    // no new tool seen, but the hold has passed: the sentence is read again
    expect(mergeStatusFrame(dropped, frame(2), 1_000 + ACTION_HOLD_MS)?.activity).toBe("Running the tests · 2s");
    // within the hold, the finished one stays dropped
    expect(mergeStatusFrame(dropped, frame(10), 1_200)?.activity ?? null).toBeNull();
  });
});

describe("B491 Claude Code's spinner detail and done line, as drawn", () => {
  it("keeps a detail with no token count (thinking, thought for)", () => {
    expect(extractStatus("✽ Pondering… (3s · thinking)")).toBe("3s · thinking");
    expect(extractStatus("✻ Pondering… (5s · thought for 3s)")).toBe("5s · thought for 3s");
    expect(extractStatusFromLines(["✻ Pondering… (5s · thought for 3s)", ...box])?.detail).toBe("5s · thought for 3s");
  });

  it("does not read a reply's parenthetical as the spinner's detail", () => {
    expect(extractStatus("● It took (5 minutes of thinking) to see it")).toBeNull();
    expect(extractStatus("  The answer (3s · thinking) quoted in prose")).toBeNull();
    expect(extractStatus("✻ Pondering… (5 minutes of thinking)")).toBeNull();
    expect(extractStatus("✻ Pondering… (1m 5s · thinking)")).toBe("1m 5s · thinking");
    expect(extractStatus("✻ Pondering… (1m 12s · thought for 1m 5s)")).toBe("1m 12s · thought for 1m 5s");
  });

  it("shows a hook phase where Claude Code draws it, first", () => {
    const d = extractStatus("· Pondering… (running UserPromptSubmit hook · 0s · ↓ 32 tokens · thought for 2s)")!;
    expect(ccDetailOrder(d)).toBe("running UserPromptSubmit hook · 0s · ↓ 32 tokens · thought for 2s");
    expect(ccDetailOrder("12s · ↓ 1k tokens")).toBe("12s · ↓ 1k tokens");
  });

  it("keeps the done line's jobs tail", () => {
    const lines = ["❯ go", "", "✻ Baked for 59s · done 7:45 PM · 1 shell, 1 monitor still running", "", ...box];
    expect(ccDoneLine(lines, 59_000)).toEqual({ verb: "Baked", tail: " · 1 shell, 1 monitor still running" });
    expect(ccDoneLine(["✻ Baked for 3s · done 3:34 PM", "", ...box], 3_000)).toEqual({ verb: "Baked", tail: "" });
  });
});
