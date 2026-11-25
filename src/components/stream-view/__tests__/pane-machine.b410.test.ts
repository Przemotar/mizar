// E27 (B410 stage 2 done, plan MZ-3): pane-machine.ts is the one owner of a pane's turn. Every turn
// signal goes through `turnSignal`; it writes the pane's turn refs and turn state, and the store's
// turn marks. The send / refused-send writes pinned here are the ones the hand-written handlers made
// before the switch (use-stream-listeners onLocalUserMsg / onSendFailed).

import { describe, it, expect, vi, beforeEach } from "vitest";
import { endedBy, owedResult, paneTurnState, registerPaneTurn, turnSignal } from "../pane-machine";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import type { PtyStatus } from "@/lib/pty-activity";

let n = 0;
let tabId = "";
beforeEach(() => {
  tabId = `tab-alpha-${n++}`;
  vi.useRealTimers();
});

function pane() {
  const x = {
    turnInProgressRef: { current: false },
    turnStartedAtRef: { current: null as number | null },
    setTurnState: vi.fn(),
    setSpinnerPhase: vi.fn(),
    setStuckTurn: vi.fn(),
    setPtyActivity: vi.fn(),
    dispatchAuq: vi.fn(),
  };
  const off = registerPaneTurn(tabId, x);
  return { ...x, off };
}
type Pane = ReturnType<typeof pane>;
const store = () => usePaneActivityStore.getState().byTab[tabId];
const st = (s: number): PtyStatus => ({ verb: "Pondering", detail: `${s}s · ↓ 12 tokens · esc to interrupt`, activity: null, activityDetail: null, tip: null });

function expectStarted(p: Pane, at: number) {
  expect(p.turnInProgressRef.current).toBe(true);
  expect(p.turnStartedAtRef.current).toBe(at);
  expect(p.setTurnState).toHaveBeenCalledExactlyOnceWith({ inProgress: true, startedAt: at, lastUsage: null });
  expect(p.setSpinnerPhase).toHaveBeenCalledExactlyOnceWith("working");
  expect(p.setStuckTurn).toHaveBeenCalledExactlyOnceWith(false);
  expect(p.setPtyActivity).toHaveBeenCalledExactlyOnceWith(null);
  expect(p.dispatchAuq).toHaveBeenCalledExactlyOnceWith({ kind: "turn-start" });
}

function expectClosed(p: Pane) {
  expect(p.turnInProgressRef.current).toBe(false);
  expect(p.turnStartedAtRef.current).toBeNull();
  expect(p.setTurnState).toHaveBeenCalledExactlyOnceWith({ inProgress: false, startedAt: null, lastUsage: null });
  expect(p.setStuckTurn).toHaveBeenCalledExactlyOnceWith(false);
  expect(p.setPtyActivity).toHaveBeenCalledExactlyOnceWith(null);
  expect(p.setSpinnerPhase).not.toHaveBeenCalled();
  expect(p.dispatchAuq).not.toHaveBeenCalled();
}

describe("E27: a send through the turn owner", () => {
  it("an idle send starts the turn at its own time, transport-opened, interrupt pending cleared", () => {
    const p = pane();
    turnSignal(tabId, { kind: "interrupt", now: 4_000 });
    const step = turnSignal(tabId, { kind: "localSend", now: 5_000 });
    expect(step.effects).toEqual([{ kind: "turnStarted", at: 5_000, how: "send" }]);
    expectStarted(p, 5_000);
    expect(paneTurnState(tabId)).toMatchObject({ parserArmed: false, interruptPending: false, lastStreamAt: 5_000 });
  });

  it("a mid-turn send joins the running turn: nothing moves, the watchdog is not reset", () => {
    const p = pane();
    turnSignal(tabId, { kind: "localSend", now: 1_000 });
    vi.clearAllMocks();
    const step = turnSignal(tabId, { kind: "localSend", now: 5_000, midTurn: true });
    expect(step.effects).toEqual([]);
    expect(p.turnStartedAtRef.current).toBe(1_000);
    expect(paneTurnState(tabId).lastStreamAt).toBe(1_000);
    for (const f of [p.setTurnState, p.setSpinnerPhase, p.setStuckTurn, p.setPtyActivity, p.dispatchAuq]) expect(f).not.toHaveBeenCalled();
  });

  it("B250 B6: a mid-turn send with no turn running starts one", () => {
    const p = pane();
    const step = turnSignal(tabId, { kind: "localSend", now: 7_000, midTurn: true });
    expect(step.effects).toEqual([{ kind: "turnStarted", at: 7_000, how: "send" }]);
    expectStarted(p, 7_000);
  });

  it("a send (not mid-turn) while a screen-armed turn runs starts a fresh one", () => {
    const p = pane();
    turnSignal(tabId, { kind: "screenStatus", status: st(2), now: 1_000 });
    vi.clearAllMocks();
    turnSignal(tabId, { kind: "localSend", now: 9_000 });
    expectStarted(p, 9_000);
  });
});

describe("E27: a refused send through the turn owner", () => {
  it("ends the running turn and announces the end in the store", () => {
    const p = pane();
    turnSignal(tabId, { kind: "localSend", now: 3_000 });
    vi.clearAllMocks();
    const step = turnSignal(tabId, { kind: "sendFailed", now: 3_200, msgId: "m-alpha" });
    expect(endedBy(step)).toBe("sendFailed");
    expectClosed(p);
    expect(store()?.lastEndTurnTs).toBeGreaterThan(0);
  });

  it("B250 M2: the queued case ends the turn the same way", () => {
    const p = pane();
    turnSignal(tabId, { kind: "localSend", now: 3_000 });
    vi.clearAllMocks();
    turnSignal(tabId, { kind: "sendFailed", now: 3_200, msgId: "m-beta", queued: true });
    expectClosed(p);
  });

  it("with no turn running the write still happens (it clears the last usage, as before)", () => {
    const p = pane();
    const step = turnSignal(tabId, { kind: "sendFailed", now: 3_200 });
    expect(step.effects).toEqual([{ kind: "announceEnd", quiet: false }]);
    expectClosed(p);
  });

  it("with no pane mounted the store still hears the end", () => {
    turnSignal(tabId, { kind: "userInput", now: 1_000 });
    turnSignal(tabId, { kind: "heartbeat", now: 1_000 });
    turnSignal(tabId, { kind: "sendFailed", now: 1_200 });
    expect(store()?.lastEndTurnTs).toBeGreaterThan(0);
    expect(store()?.lastUserInputTs).toBeGreaterThan(0);
  });
});

describe("E27: the owner writes every turn change, whoever saw it", () => {
  it("a screen spinner arms the turn and its leaving closes it, on the refs at once", () => {
    const p = pane();
    turnSignal(tabId, { kind: "screenStatus", status: st(3), now: 10_000 });
    expect(p.turnInProgressRef.current).toBe(true);
    expect(p.turnStartedAtRef.current).toBe(7_000);
    turnSignal(tabId, { kind: "screenStatus", status: null, now: 11_000 });
    expect(p.turnInProgressRef.current).toBe(false);
    const updates = p.setTurnState.mock.calls.map(([u]) => (u as (s: object) => object)({ lastUsage: "kept" }));
    expect(updates).toEqual([
      { lastUsage: "kept", inProgress: true, startedAt: 7_000 },
      { lastUsage: "kept", inProgress: false, startedAt: null },
    ]);
  });

  it("a result ends the turn and announces it; one a screen-ended turn owed only takes its debt down", () => {
    const p = pane();
    const T = Date.now(); // the store stamps with the clock
    // a send as send-message makes it: his input, the pane's activity, the local echo
    for (const kind of ["userInput", "heartbeat", "localSend"] as const) turnSignal(tabId, { kind, now: T });
    turnSignal(tabId, { kind: "screenStatus", status: st(1), now: T + 1_000 });
    const screen = turnSignal(tabId, { kind: "screenDoneRow", doneRow: "✻ Baked for 3s · done 3:34 PM", now: T + 3_000 });
    expect(endedBy(screen)).toBe("screen");
    expect(store()?.screenEndAt).toBeGreaterThan(0);
    const late = turnSignal(tabId, { kind: "transcriptRecord", record: "result", now: T + 4_000 });
    expect(owedResult(late)).toBe(true);
    expect(endedBy(late)).toBeNull();
    turnSignal(tabId, { kind: "localSend", now: T + 5_000 });
    const end = turnSignal(tabId, { kind: "transcriptRecord", record: "result", now: T + 6_000 });
    expect(endedBy(end)).toBe("result");
    expect(p.turnInProgressRef.current).toBe(false);
  });

  it("an idle or automatic compaction ends quietly, his /compact as his turn (B181)", () => {
    pane();
    turnSignal(tabId, { kind: "localSend", now: 1_000 });
    const store = () => usePaneActivityStore.getState().byTab[tabId]!;
    turnSignal(tabId, { kind: "transcriptRecord", record: "compactBoundary", trigger: "auto", now: 2_000 });
    // quiet: the activity goes back to the last end, no end is announced
    expect(store().lastActivityTs).toBe(store().lastEndTurnTs);
    expect(store().endSeq ?? 0).toBe(0);
    turnSignal(tabId, { kind: "transcriptRecord", record: "compactBoundary", trigger: "manual", now: 3_000 });
    expect(store()).toMatchObject({ lastEndTurnTs: 3_000, endSeq: 1 });
  });

  it("a machine that took signals before the pane mounted keeps its turn, and the pane is brought to it", () => {
    turnSignal(tabId, { kind: "screenStatus", status: st(2), now: 5_000 });
    const p = pane();
    expect(p.turnInProgressRef.current).toBe(true);
    expect(p.turnStartedAtRef.current).toBe(3_000);
    p.off();
  });
});
