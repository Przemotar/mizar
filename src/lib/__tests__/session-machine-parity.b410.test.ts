// B410 stage 1, side by side: today's decision code (StreamView's onStatus / onTurnDoneRow and the
// send / record handlers, written out below with the real screenEndsTurn, isStaleStatus,
// createSpinnerClock and the real paneActivityStore) and the SessionMachine get the same signal
// sequences; after every signal they must agree on the turn, the status shown, the screen end,
// the owed result and the store's stamps. Fixed sequences, then seeded random ones.
//
// B410 stage 2 (done in run task 10): every signal now runs through the pane's turn owner
// (pane-machine.ts), so the hand-written handlers it replaced are kept here word for word as the
// reference the machine is held to (frozenSend / frozenSendFailed and the decision code below); the
// owner's own writes are tested in stream-view/__tests__/pane-machine.b410.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialSessionState, owedResultsAt, reduce, RESUME_SETTLE_MS, screenEndHeldAt, type Effect, type SessionState, type Signal } from "@/lib/session-machine";
import { screenEndsTurn } from "@/lib/screen-turn-done";
import { createSpinnerClock, isStaleStatus, NO_SPINNER_CLOCK, SPINNER_TICK_GRACE_MS, stepSpinnerClock } from "@/lib/stale-status";
import { statusElapsedMs, type PtyStatus } from "@/lib/pty-activity";
import type { Dispatch, SetStateAction } from "react";
import type { AuqEvent } from "@/lib/auq-lifecycle";
import type { TurnState } from "@/components/stream-view/event-context";

/** The pane's turn refs and setters as the handlers wrote them before the switch. */
interface OldIo {
  turnInProgressRef: { current: boolean };
  turnStartedAtRef: { current: number | null };
  parserArmedTurnRef: { current: boolean };
  interruptPendingRef: { current: boolean };
  lastStreamTsRef: { current: number };
  setTurnState: Dispatch<SetStateAction<TurnState>>;
  setSpinnerPhase: Dispatch<SetStateAction<"thinking" | "working">>;
  setStuckTurn: Dispatch<SetStateAction<boolean>>;
  setPtyActivity: Dispatch<SetStateAction<PtyStatus | null>>;
  dispatchAuq: (evt: AuqEvent) => void;
}

const st = (elapsedS: number, compact = false): PtyStatus => ({
  verb: "Pondering",
  detail: `${elapsedS}s · ↓ 12 tokens · esc to interrupt`,
  activity: null,
  activityDetail: null,
  tip: null,
  ...(compact ? { compact: { label: "Compacting conversation" } as unknown as PtyStatus["compact"] } : {}),
});
const DONE_A = "✻ Baked for 3s · done 3:34 PM";
const DONE_B = "✻ Brewed for 9s · done 3:36 PM";

interface Decision {
  inProgress: boolean;
  startedAt: number | null;
  parserArmed: boolean;
  interruptPending: boolean;
  status?: "none" | "shown";
  screenEnd?: boolean;
  owed?: boolean;
}

/** onLocalUserMsg's turn writes as they stood before the switch (removed in 497ebb6f). */
function frozenSend(sig: Extract<Signal, { kind: "localSend" }>, io: OldIo): void {
  if (sig.midTurn && io.turnInProgressRef.current) return;
  const now = sig.now;
  io.turnInProgressRef.current = true;
  io.turnStartedAtRef.current = now;
  io.parserArmedTurnRef.current = false;
  io.interruptPendingRef.current = false;
  io.setTurnState({ inProgress: true, startedAt: now, lastUsage: null });
  io.setSpinnerPhase("working");
  io.lastStreamTsRef.current = now;
  io.setStuckTurn(false);
  io.setPtyActivity(null);
  io.dispatchAuq({ kind: "turn-start" });
}

/** onSendFailed's turn writes as they stood before the switch (removed in 497ebb6f). */
function frozenSendFailed(io: OldIo): void {
  io.turnInProgressRef.current = false;
  io.setTurnState({ inProgress: false, startedAt: null, lastUsage: null });
  io.setStuckTurn(false);
  io.setPtyActivity(null);
}

/** E27: the store's turn marks as they decided before they became the machine's projection, frozen
 *  here (the fields the comparison reads; the B337 confirm and the end counters left out). */
type Frozen = { lastActivityTs: number; lastEndTurnTs: number; lastUserInputTs: number; resumeSettleUntil?: number; screenEndAt?: number; resultsOwedAt?: number[] };
function frozenStore() {
  const byTab: Record<string, Frozen> = {};
  const at = (id: string) => (byTab[id] ??= { lastActivityTs: 0, lastEndTurnTs: 0, lastUserInputTs: 0 });
  return {
    byTab,
    markActivity(id: string, opts?: { live?: boolean }) {
      const p = at(id), now = Date.now();
      if ((!opts?.live && screenEndHeldAt(p, now)) || (p.resumeSettleUntil && now < p.resumeSettleUntil)) return;
      Object.assign(p, { lastActivityTs: now, screenEndAt: 0 });
    },
    markEndTurn(id: string) {
      const now = Date.now();
      Object.assign(at(id), { lastEndTurnTs: now, lastActivityTs: now, screenEndAt: 0 });
    },
    markUserInput(id: string) {
      Object.assign(at(id), { lastUserInputTs: Date.now(), resumeSettleUntil: 0, screenEndAt: 0 });
    },
    markResumed(id: string, closed: boolean) {
      const p = at(id), now = Date.now();
      if (p.lastUserInputTs > 0) return;
      Object.assign(p, closed ? { lastEndTurnTs: now, lastActivityTs: now, resumeSettleUntil: now + RESUME_SETTLE_MS } : { lastActivityTs: now, resumeSettleUntil: 0 });
    },
    markScreenEnd(id: string) {
      const p = byTab[id], now = Date.now();
      if (!p || p.lastActivityTs <= p.lastEndTurnTs) return;
      Object.assign(p, { lastEndTurnTs: now, lastActivityTs: now, screenEndAt: now, resultsOwedAt: [...owedResultsAt(p, now), now] });
    },
    takeOwedResult(id: string): boolean {
      const p = byTab[id], now = Date.now();
      const left = owedResultsAt(p, now);
      if (!p || left.shift() === undefined) return false;
      Object.assign(p, { resultsOwedAt: left }, left.length === 0 && screenEndHeldAt(p, now) ? { screenEndAt: 0 } : {});
      return true;
    },
  };
}

/** The code before the switch, as StreamView, use-stream-listeners, handle-stream-event and
 *  send-message ran it. */
function oldPane(tabId: string, frozen: ReturnType<typeof frozenStore>) {
  const store = () => frozen;
  const clock = createSpinnerClock();
  const r = {
    inProgress: false,
    startedAt: null as number | null,
    parserArmed: false,
    spinnerTurn: null as number | null,
    parserClosedTurn: null as number | null,
    lastDoneRow: null as string | null,
    armDoneRow: null as string | null,
    compactSeen: false,
    interruptPending: false,
    lastStream: 0,
    /** B854: the status on screen that may arm a turn. */
    statusOnScreen: null as { status: PtyStatus; at: number } | null,
  };
  /** B854: the spinner clock's state, for the re-arm's ticking test. */
  let b854Clock = NO_SPINNER_CLOCK;
  const ref = <K extends keyof typeof r>(k: K) => ({
    get current() {
      return r[k];
    },
    set current(v: (typeof r)[K]) {
      r[k] = v;
    },
  });
  /** What the setters got, in order, and the refs right after a switched signal (before the commit). */
  const trace: unknown[] = [];
  /** The turn state waiting for the commit; StreamView's effect then syncs the two refs from it. */
  let pending: TurnState | null = null;
  const io: OldIo = {
    turnInProgressRef: ref("inProgress"),
    turnStartedAtRef: ref("startedAt"),
    parserArmedTurnRef: ref("parserArmed"),
    interruptPendingRef: ref("interruptPending"),
    lastStreamTsRef: ref("lastStream"),
    setTurnState: (v) => {
      trace.push(["turnState", v]);
      pending = v as TurnState;
    },
    setSpinnerPhase: (v) => trace.push(["spinnerPhase", v]),
    setStuckTurn: (v) => trace.push(["stuckTurn", v]),
    setPtyActivity: (v) => trace.push(["ptyActivity", v]),
    dispatchAuq: (e) => trace.push(["auq", e]),
  };
  const switched = (frozen: () => void) => {
    frozen();
    trace.push(["refs at once", { ...r }]);
  };
  const apply = (sig: Signal, commit = true): Decision => {
    const now = "now" in sig ? sig.now : Date.now();
    vi.setSystemTime(now);
    const out: Decision = { inProgress: false, startedAt: null, parserArmed: false, interruptPending: false };
    switch (sig.kind) {
      case "userInput":
        store().markUserInput(tabId);
        break;
      case "heartbeat":
        store().markActivity(tabId);
        break;
      case "screenLive":
        store().markActivity(tabId, { live: true });
        r.lastStream = now;
        break;
      case "streamActivity":
        r.lastStream = now;
        break;
      case "interrupt":
        r.interruptPending = true;
        break;
      case "resumed":
        store().markResumed(tabId, sig.lastTurnClosed);
        break;
      case "localSend":
        switched(() => frozenSend(sig, io));
        break;
      case "sendFailed":
        store().markEndTurn(tabId); // send-message, before it reports the refused write
        switched(() => frozenSendFailed(io));
        break;
      case "transcriptRecord":
        if (sig.record === "result") {
          out.owed = store().takeOwedResult(tabId);
          if (!out.owed) {
            r.inProgress = false;
            r.startedAt = null;
            r.interruptPending = false;
            store().markEndTurn(tabId);
            // B854: a live status still on screen re-arms the turn as the screen's
            const on = r.statusOnScreen;
            const ticking = now - b854Clock.movedAt <= SPINNER_TICK_GRACE_MS;
            if (on && (ticking || !isStaleStatus(on.status, on.at, store().byTab[tabId]?.lastEndTurnTs ?? 0))) {
              const startedAt = on.at - (statusElapsedMs(on.status.detail) ?? 0);
              Object.assign(r, { inProgress: true, startedAt, parserArmed: true, parserClosedTurn: null, spinnerTurn: startedAt, armDoneRow: r.lastDoneRow, compactSeen: Boolean(on.status.compact) });
              store().byTab[tabId]!.lastActivityTs = now + 1;
            }
          }
        } else if (sig.record === "assistant") {
          store().markActivity(tabId);
          if (!screenEndHeldAt(store().byTab[tabId], now) && !r.inProgress) {
            r.inProgress = true;
            r.startedAt = now;
          }
        }
        break;
      case "screenStatus": {
        const raw = sig.status;
        const ticking = clock.ticking(raw, now);
        const status = !ticking && isStaleStatus(raw, now, store().byTab[tabId]?.lastEndTurnTs ?? 0) ? null : raw;
        out.status = status ? "shown" : "none";
        b854Clock = stepSpinnerClock(b854Clock, raw, now).clock;
        r.statusOnScreen = status && sig.armsTurn !== false ? { status, at: now } : null;
        if (status && !r.inProgress && sig.armsTurn !== false) {
          const startedAt = now - (statusElapsedMs(status.detail) ?? 0);
          r.inProgress = true;
          r.startedAt = startedAt;
          r.parserArmed = true;
          r.parserClosedTurn = null;
        }
        if (status && r.inProgress) {
          if (r.spinnerTurn !== r.startedAt) {
            r.spinnerTurn = r.startedAt;
            r.armDoneRow = r.lastDoneRow;
            r.compactSeen = false;
          }
          if (status.compact) r.compactSeen = true;
        }
        if (!status && r.parserArmed) {
          r.parserArmed = false;
          r.parserClosedTurn = r.startedAt;
          r.inProgress = false;
          r.startedAt = null;
        }
        break;
      }
      case "screenDoneRow": {
        const ends = screenEndsTurn({
          doneRow: sig.doneRow,
          turnInProgress: r.inProgress,
          turnStartedAt: r.startedAt,
          spinnerTurn: r.spinnerTurn,
          parserClosedTurn: r.parserClosedTurn,
          armDoneRow: r.armDoneRow,
          compacting: r.compactSeen || Boolean(sig.compacting),
        });
        if (sig.doneRow) {
          r.lastDoneRow = sig.doneRow;
          r.statusOnScreen = null; // B854
        }
        out.screenEnd = false;
        if (!ends) break;
        r.spinnerTurn = null;
        r.parserClosedTurn = null;
        if (r.inProgress) {
          r.inProgress = false;
          r.parserArmed = false;
          r.startedAt = null;
        }
        const before = store().byTab[tabId]?.screenEndAt ?? 0;
        store().markScreenEnd(tabId);
        out.screenEnd = (store().byTab[tabId]?.screenEndAt ?? 0) !== before;
        break;
      }
      default:
        throw new Error(`oldPane: ${sig.kind} is not part of the parity set`);
    }
    if (commit && pending) {
      r.inProgress = pending.inProgress;
      r.startedAt = pending.startedAt;
      pending = null;
    }
    out.inProgress = r.inProgress;
    out.startedAt = r.startedAt;
    out.parserArmed = r.parserArmed;
    out.interruptPending = r.interruptPending;
    return out;
  };
  return { apply, refs: () => ({ ...r }), takeTrace: () => trace.splice(0) };
}

function machineDecision(state: SessionState, effects: Effect[], sig: Signal): Decision {
  const out: Decision = {
    inProgress: state.inProgress,
    startedAt: state.startedAt,
    parserArmed: state.parserArmed,
    interruptPending: state.interruptPending,
  };
  if (sig.kind === "screenStatus") {
    const e = effects.find((x) => x.kind === "status") as { status: PtyStatus | null } | undefined;
    out.status = e?.status ? "shown" : "none";
  }
  if (sig.kind === "screenDoneRow") out.screenEnd = effects.some((x) => x.kind === "screenEnd");
  if (sig.kind === "transcriptRecord" && sig.record === "result") out.owed = effects.some((x) => x.kind === "owedResult");
  return out;
}

let seq = 0;
function sideBySide(signals: Signal[]): void {
  const tabId = `tab-parity-${seq++}`;
  const frozen = frozenStore();
  const old = oldPane(tabId, frozen);
  let state = initialSessionState();
  signals.forEach((sig, i) => {
    const want = old.apply(sig);
    const step = reduce(state, sig);
    state = step.state;
    const got = machineDecision(state, step.effects, sig);
    const a = frozen.byTab[tabId];
    const ctx = `step ${i} ${JSON.stringify(sig)} in ${JSON.stringify(signals.slice(Math.max(0, i - 4), i))}`;
    expect(got, ctx).toEqual(want);
    expect(
      { lastEndAt: state.lastEndAt, activityAt: state.activityAt, screenEndAt: state.screenEndAt },
      `store stamps, ${ctx}`,
    ).toEqual({ lastEndAt: a?.lastEndTurnTs ?? 0, activityAt: a?.lastActivityTs ?? 0, screenEndAt: a?.screenEndAt ?? 0 });
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const T = 1_700_000_000_000;
const send = (now: number, midTurn = false): Signal[] => [
  { kind: "userInput", now },
  { kind: "heartbeat", now },
  { kind: "localSend", now, midTurn },
];

describe("B410 parity - fixed sequences", () => {
  it("a send, its spinner, the done row, the late reply and result", () => {
    sideBySide([
      ...send(T),
      { kind: "screenStatus", status: st(1), now: T + 1000 },
      { kind: "screenLive", now: T + 1000 },
      { kind: "screenStatus", status: st(2), now: T + 2000 },
      { kind: "screenStatus", status: null, now: T + 2500 },
      { kind: "screenDoneRow", doneRow: DONE_A, now: T + 2600 },
      { kind: "transcriptRecord", record: "assistant", now: T + 2900 },
      { kind: "transcriptRecord", record: "result", now: T + 5000 },
    ]);
  });

  it("B252 leftover then B394 ticking hook spinner after a result", () => {
    sideBySide([
      { kind: "transcriptRecord", record: "assistant", now: T },
      { kind: "transcriptRecord", record: "result", now: T + 100 },
      { kind: "screenStatus", status: st(469), now: T + 1000 },
      { kind: "screenStatus", status: st(469), now: T + 2000 },
      { kind: "screenStatus", status: st(20), now: T + 3000 },
      { kind: "screenStatus", status: st(21), now: T + 4000 },
      { kind: "screenStatus", status: st(22), now: T + 5000 },
      { kind: "screenStatus", status: null, now: T + 6000 },
      { kind: "screenDoneRow", doneRow: DONE_A, now: T + 6100 },
    ]);
  });

  it("a screen end with the turn already closed in the store owes nothing (markScreenEnd's guard)", () => {
    sideBySide([
      { kind: "screenStatus", status: st(1), now: T + 1000 },
      { kind: "screenStatus", status: null, now: T + 1500 },
      { kind: "screenDoneRow", doneRow: DONE_A, now: T + 1600 },
      { kind: "transcriptRecord", record: "result", now: T + 3000 },
    ]);
  });

  it("a resume onto a closed history makes an older spinner a leftover; his send ends the settle", () => {
    sideBySide([
      { kind: "resumed", now: T, lastTurnClosed: true },
      { kind: "screenStatus", status: st(30), now: T + 500 },
      { kind: "heartbeat", now: T + 600 },
      ...send(T + 5000),
      { kind: "resumed", now: T + 5100, lastTurnClosed: true },
      { kind: "screenStatus", status: st(1), now: T + 6000 },
    ]);
  });

  it("the compaction row as the turn's spinner keeps its done row from ending the turn", () => {
    sideBySide([
      ...send(T),
      { kind: "screenStatus", status: st(2, true), now: T + 2000 },
      { kind: "screenDoneRow", doneRow: DONE_A, now: T + 3000 },
      { kind: "screenStatus", status: st(3), now: T + 4000 },
      { kind: "screenDoneRow", doneRow: DONE_B, now: T + 5000, compacting: true },
    ]);
  });
});

describe("B410 parity - a send and a refused send (stage 2)", () => {
  const refused = (now: number, queued = false): Signal => ({ kind: "sendFailed", now, msgId: "m-alpha", queued });
  const fixed: [string, Signal[]][] = [
    ["a refused send ends the turn it opened", [...send(T), refused(T + 200), { kind: "screenStatus", status: st(1), now: T + 1000 }]],
    ["B250 M2: the queued case ends it the same way", [...send(T), refused(T + 200, true), ...send(T + 5000)]],
    ["a refused send with no turn running still writes", [refused(T), refused(T + 100)]],
    ["a refused mid-turn send ends the running turn", [...send(T), ...send(T + 1000, true), refused(T + 1200)]],
    ["a mid-turn send with no turn running starts one (B250 B6)", [...send(T, true), { kind: "transcriptRecord", record: "result", now: T + 900 }, ...send(T + 1000, true)]],
    ["a mid-turn send into a running turn moves nothing", [...send(T), { kind: "streamActivity", now: T + 400 }, ...send(T + 900, true)]],
    ["a fresh send supersedes a pending interrupt, a refused one leaves it", [...send(T), { kind: "interrupt", now: T + 100 }, refused(T + 200), ...send(T + 300)]],
    ["a send on a screen-armed turn makes it the transport's", [{ kind: "screenStatus", status: st(2), now: T }, ...send(T + 500), { kind: "screenStatus", status: null, now: T + 900 }]],
    ["a refused send inside the screen-end hold lifts it", [...send(T), { kind: "screenStatus", status: st(1), now: T + 1000 }, { kind: "screenDoneRow", doneRow: DONE_A, now: T + 1500 }, refused(T + 1600), { kind: "transcriptRecord", record: "assistant", now: T + 1700 }]],
  ];

  it.each(fixed)("%s: the machine agrees with today's code", (_name, signals) => {
    sideBySide(signals);
  });

});

/** Seeded LCG: the same sequences every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function randomSequence(rand: () => number, n: number, extra: string[] = []): Signal[] {
  const out: Signal[] = [];
  let now = T;
  let spinnerFrom: number | null = null;
  const pick = <X,>(xs: X[]): X => xs[Math.floor(rand() * xs.length)]!;
  if (rand() < 0.3) out.push({ kind: "resumed", now, lastTurnClosed: rand() < 0.7 });
  for (let i = 0; i < n; i++) {
    now += rand() < 0.05 ? 31_000 : Math.floor(50 + rand() * 3000);
    const what = pick(["send", "mid", "beat", "live", "spin", "spin", "spin", "noSpin", "leftover", "done", "doneB", "done0", "result", "assistant", "resume", ...extra]);
    switch (what) {
      case "send":
        out.push(...send(now));
        break;
      case "mid":
        out.push(...send(now, true));
        break;
      case "beat":
        out.push({ kind: "heartbeat", now });
        break;
      case "live":
        out.push({ kind: "screenLive", now });
        break;
      case "spin":
        spinnerFrom ??= now - Math.floor(rand() * 5000);
        out.push({ kind: "screenStatus", status: st(Math.floor((now - spinnerFrom) / 1000), rand() < 0.1), now, armsTurn: rand() < 0.95 });
        break;
      case "noSpin":
        spinnerFrom = null;
        out.push({ kind: "screenStatus", status: null, now });
        break;
      case "leftover":
        out.push({ kind: "screenStatus", status: st(469), now });
        break;
      case "done":
      case "doneB":
        out.push({ kind: "screenDoneRow", doneRow: what === "done" ? DONE_A : DONE_B, now, compacting: rand() < 0.1 });
        break;
      case "done0":
        out.push({ kind: "screenDoneRow", doneRow: null, now });
        break;
      case "result":
        out.push({ kind: "transcriptRecord", record: "result", now });
        break;
      case "assistant":
        out.push({ kind: "transcriptRecord", record: "assistant", now });
        break;
      case "resume":
        out.push({ kind: "resumed", now, lastTurnClosed: rand() < 0.5 });
        break;
      case "failed":
        out.push({ kind: "sendFailed", now, msgId: "m-beta", queued: rand() < 0.3 });
        break;
      case "interrupt":
        out.push({ kind: "interrupt", now });
        break;
      case "stream":
        out.push({ kind: "streamActivity", now });
        break;
    }
  }
  return out;
}

describe("B410 parity - seeded random sequences", () => {
  it("400 sequences of 40 signals agree step by step", () => {
    const rand = rng(410);
    for (let k = 0; k < 400; k++) sideBySide(randomSequence(rand, 40));
  });

  const STAGE_2 = ["failed", "failed", "interrupt", "stream"];

  it("B410 stage 2: 400 sequences with refused sends and interrupts agree step by step", () => {
    const rand = rng(4102);
    for (let k = 0; k < 400; k++) sideBySide(randomSequence(rand, 40, STAGE_2));
  });
});

describe("B410 parity - the reducer is pure", () => {
  it("does not touch its input state", () => {
    const s0 = initialSessionState();
    const frozen = JSON.stringify(s0);
    reduce(s0, { kind: "localSend", now: T });
    expect(JSON.stringify(s0)).toBe(frozen);
  });
});
