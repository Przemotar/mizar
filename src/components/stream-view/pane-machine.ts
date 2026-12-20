// B410 stage 2 done (plan MZ-3, run task 10): THE owner of a pane's turn. Every place that sees a
// turn signal (a send, a transcript record, the screen's spinner, done row or live beat, an Esc, the
// watchdog's tick, a resume, the session's end) calls `turnSignal(tabId, signal)`; the pane's
// SessionMachine (lib/session-machine.ts) decides, and this file alone applies the decision:
//   - the pane's read surface: turnInProgressRef / turnStartedAtRef and turnState's inProgress /
//     startedAt (StreamView registers them with `registerPaneTurn`);
//   - the store's turn fields (E27): the machine models every one, and after each step they go to the
//     store's one sink, `applyMarks` (a resumed closed history also counts as seen, B493).
// Callers keep only what is theirs (their rows, the spinner row, the card machine) and read the
// decision from the returned Step (`endedBy`, `owedResult`). The machine state lives here, one per
// pane, created on its first signal and seeded from the store, so a signal sent while no pane is
// mounted (a queued send) still moves the store; a pane whose store entry was cleared starts again.

import type { Dispatch, SetStateAction } from "react";
import type { AuqEvent } from "@/lib/auq-lifecycle";
import type { PtyStatus } from "@/lib/pty-activity";
import { initialSessionState, reduce, sameMarks, turnMarks, withMarks, type EndHow, type SessionState, type Signal, type Step, type TurnEndScreen } from "@/lib/session-machine";
import { extractStatusFromLines } from "@/lib/pty-activity";
import { parseAuqMenu } from "@/lib/pty-auq";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { noteSeen } from "@/stores/paneSignalStore";
import { noteTurnEnd } from "@/stores/lastRequestStore";
import type { TurnState } from "./event-context";

type Ref<T> = { current: T };

export interface PaneTurnIo {
  turnInProgressRef: Ref<boolean>;
  turnStartedAtRef: Ref<number | null>;
  setTurnState: Dispatch<SetStateAction<TurnState>>;
  setSpinnerPhase: Dispatch<SetStateAction<"thinking" | "working">>;
  setStuckTurn: Dispatch<SetStateAction<boolean>>;
  setPtyActivity: Dispatch<SetStateAction<PtyStatus | null>>;
  dispatchAuq: (evt: AuqEvent) => void;
}

interface PaneTurn {
  state: SessionState;
  io: PaneTurnIo | null;
}

const panes = new Map<string, PaneTurn>();

/** A fresh machine with the store's view of the pane (a remounted pane's refs start closed too). */
function seeded(tabId: string): SessionState {
  // T607: the watchdog counts from the pane's start
  return { ...withMarks(initialSessionState(), usePaneActivityStore.getState().byTab[tabId]), lastStreamAt: Date.now() };
}

function paneOf(tabId: string): PaneTurn {
  let p = panes.get(tabId);
  if (!p) {
    p = { state: seeded(tabId), io: null };
    panes.set(tabId, p);
  } else {
    const entry = usePaneActivityStore.getState().byTab[tabId];
    // its store entry was cleared (the pane closed): what it modelled went too; a field written
    // outside the machine (a test's fixture) is taken over, never overwritten
    if (!entry) p.state = seeded(tabId);
    else if (!sameMarks(turnMarks(p.state), entry)) p.state = withMarks(p.state, entry);
  }
  return p;
}

/** StreamView hands its turn surface over; returns the unregister. A machine that already took
 *  signals with no pane mounted (a queued send; a child's effect runs before StreamView's) keeps
 *  its state, and the surface is brought to it. */
export function registerPaneTurn(tabId: string, io: PaneTurnIo): () => void {
  const had = panes.get(tabId);
  const p: PaneTurn = had && !had.io ? had : { state: seeded(tabId), io: null };
  p.io = io;
  p.state = { ...p.state, lastStreamAt: Math.max(p.state.lastStreamAt, Date.now()) }; // T607: from the mount
  panes.set(tabId, p);
  if (p.state.inProgress) {
    io.turnInProgressRef.current = true;
    io.turnStartedAtRef.current = p.state.startedAt;
    io.setTurnState((prev) => ({ ...prev, inProgress: true, startedAt: p.state.startedAt }));
  }
  return () => {
    if (panes.get(tabId) === p) panes.delete(tabId);
  };
}

/** The machine's state for a pane (the watchdog's clock, the sub-turn's owed result). */
export function paneTurnState(tabId: string): SessionState {
  return paneOf(tabId).state;
}

/** How the step ended the running turn, if it did. */
export function endedBy(step: Step): EndHow | null {
  for (const e of step.effects) if (e.kind === "turnEnded") return e.how;
  return null;
}

/** The spinner row a screenStatus step keeps after the B252 / B394 filter (null = none). */
export function shownStatus(step: Step): PtyStatus | null {
  for (const e of step.effects) if (e.kind === "status") return e.status;
  return null;
}

/** B854: what the session's screen shows as a turn-end record lands, read fresh (the status
 *  reader's last word can be old: it stops at a menu, and the store's menu flag follows a render). */
export function turnEndScreen(lines: string[] | null | undefined): TurnEndScreen | null {
  if (!lines) return null;
  return { status: extractStatusFromLines(lines) !== null, menu: parseAuqMenu(lines) !== null };
}

/** B854: the turn end re-armed the turn its spinner, still on screen, runs (keep the spinner row). */
export function rearmed(step: Step): boolean {
  return step.effects.some((e) => e.kind === "turnStarted");
}

/** B317 M1: the `result` belonged to a turn the screen already ended (write its done line only). */
export function owedResult(step: Step): boolean {
  return step.effects.some((e) => e.kind === "owedResult");
}

/** T328: a turn the transport opened - the refs at once (a `result` can arrive before the commit). */
function startSent(io: PaneTurnIo, at: number): void {
  io.setSpinnerPhase("working"); // T603: working until a thinking_delta arrives
  io.setStuckTurn(false);
  io.setPtyActivity(null); // T611: no stale activity on a fresh turn
  io.dispatchAuq({ kind: "turn-start" });
  io.setTurnState({ inProgress: true, startedAt: at, lastUsage: null });
}

function applyPane(io: PaneTurnIo, signal: Signal, step: Step): void {
  const s = step.state;
  const started = step.effects.find((e) => e.kind === "turnStarted");
  const changed = io.turnInProgressRef.current !== s.inProgress || io.turnStartedAtRef.current !== s.startedAt;
  io.turnInProgressRef.current = s.inProgress;
  io.turnStartedAtRef.current = s.startedAt;
  if (started?.how === "send") return startSent(io, started.at);
  // T1368 F4: a refused send clears the last usage, the stuck flag and the spinner row, turn or not
  if (signal.kind === "sendFailed") {
    io.setTurnState({ inProgress: false, startedAt: null, lastUsage: null });
    io.setStuckTurn(false);
    io.setPtyActivity(null);
    return;
  }
  if (changed) io.setTurnState((prev) => ({ ...prev, inProgress: s.inProgress, startedAt: s.startedAt }));
}

/** The store's side of a step: the turn fields the machine holds now (E27: its one writer). */
function applyStore(tabId: string, signal: Signal, prev: SessionState, step: Step): void {
  const store = usePaneActivityStore.getState();
  const marks = turnMarks(step.state);
  if (!sameMarks(marks, turnMarks(prev)) || !store.byTab[tabId]) store.applyMarks(tabId, marks);
  // I0043: one last-request clock (a resume stamps its old history's end with now: not a request)
  if (marks.lastEndTurnTs > prev.lastEndAt && marks.lastEndTurnTs !== marks.resumedEndTs) noteTurnEnd(tabId, marks.lastEndTurnTs);
  // B493: a resumed closed history is not a finished turn for him - its end counts as seen (only
  // when the restore applied: after his send it changes nothing)
  if (signal.kind === "resumed" && signal.lastTurnClosed && step.state !== prev) noteSeen(tabId, signal.now);
}

/** B853: Claude Code's sign that it has his message (its record of it, a reply, its queue's
 *  enqueue) - a signal only while a send waits for one, so nothing else moves. `at`: the record's
 *  own time; one written before the send (a late record of the turn before) is no sign of it. */
export function noteSendConfirmed(tabId: string, at: number | null = null): void {
  const s = paneOf(tabId).state;
  if (!s.sendUnconfirmed) return;
  if (at !== null && s.startedAt !== null && at < s.startedAt) return;
  turnSignal(tabId, { kind: "sendConfirmed", now: Date.now() });
}

/** One turn signal through the pane's machine: decide, then apply to the pane and the store. */
export function turnSignal(tabId: string, signal: Signal): Step {
  const p = paneOf(tabId);
  const prev = p.state;
  const step = reduce(prev, signal);
  p.state = step.state;
  if (p.io) applyPane(p.io, signal, step);
  applyStore(tabId, signal, prev, step);
  return step;
}
