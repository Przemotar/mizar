// B410 (audit B404 step 6): one pure reducer for a session's turn lifecycle,
// `reduce(state, signal) -> { state, effects }`. No React, no stores, no timers: every input is a
// signal (with its own `now`), every output is a plain description the caller acts on.
//
// B410 stage 2 done (run task 10, plan MZ-3): this machine decides every turn signal. The one owner
// that feeds it and applies its effects is components/stream-view/pane-machine.ts (`turnSignal`):
// the pane's turnInProgressRef / turnStartedAtRef / turnState and the store's turn marks are written
// there alone. E27: every turn field of paneActivityStore is modelled here (`turnMarks` maps them)
// and the store writes them through one sink, `applyMarks`, deciding nothing; the machine is seeded
// from the store when a pane registers or its store entry was cleared.
//
// Signal                         -> transition (who sends it)
// localSend {midTurn:false}      -> turn starts at `now`, opened by the transport (not the screen);
//                                   interrupt pending cleared (use-stream-listeners onLocalUserMsg)
// localSend {midTurn:true}       -> joins the running turn (nothing moves); with no turn running it
//                                   starts one as above (B250 B6)
// userInput                      -> his input: releases the B317 hold and the resume settle
//                                   (send-message, a typed prompt in the transcript, the queue drain,
//                                   the tray's Send now)
// heartbeat {stream?}            -> activity (not live): Claude Code's PTY activity, a send; held
//                                   off while the screen-end hold or the resume settle runs; only
//                                   Claude Code's own (`stream`) resets the watchdog clock
// sendFailed {queued?}           -> turn ends (both cases; `queued` only changes the bubble);
//                                   an announced end (use-stream-listeners onSendFailed, send-message)
// transcriptRecord result        -> if a screen-ended turn owes its result (B317 M1): only its done
//                                   line, nothing else moves; else the turn ends, interrupt pending
//                                   cleared, an announced end (handle-stream-event)
// transcriptRecord assistant     -> activity (not live); post-compact card closes; a turn starts
//                                   at `now` unless one runs or the screen ended the last one < 30 s
//                                   ago (B317 hold)
// transcriptRecord user          -> nothing (watchdog heartbeat only)
// transcriptRecord localCommand  -> turn ends, an announced end (handle-system-event, s698 #16)
//                                   B854 (result too): right after Claude Code's own queue, a
//                                   status still on screen (read fresh), no menu, re-arms the turn
//                                   as the screen's at once
// ccQueue {queued}               -> B854: Claude Code's own queue on screen or not (StreamView)
// transcriptRecord compactBoundary -> post-compact card opens, turn ends; a quiet end for an
//                                   idle / auto trigger (B181), else an announced end
// transcriptRecord promptRefused -> (hook-blocked prompt B24, unknown command B48) turn ends,
//                                   an announced end
// screenStatus {status, armsTurn}-> B394: the spinner clock is fed; B252: a status whose clock
//                                   started > 3 s before the last turn end is a leftover (null),
//                                   unless that clock ticks; a status with no turn running arms one
//                                   (started now - elapsed, opened by the screen) unless a full-screen
//                                   view is opening (B250 B7); with a turn running, the first status
//                                   of that turn remembers it (spinnerTurn) and the done row on screen
//                                   then (armDoneRow); a compaction row marks compactSeen; no status
//                                   closes a turn the screen opened (s837 point 29) and remembers it
//                                   (parserClosedTurn) (StreamView onStatus)
// screenLive                     -> activity (live): a moving spinner releases the hold (not
//                                   inside the resume settle)
// screenDoneRow {doneRow}        -> B317: ends the turn when this turn's spinner was seen first, the
//                                   row differs from the one on screen when it came, and no
//                                   compaction runs (screenEndsTurn); the screen end then owes the
//                                   result - only when the store reads the turn open (activity after
//                                   the last end); the row is remembered (StreamView onTurnDoneRow)
// interrupt                      -> the interrupt went out: pending, sent at `now`
// tick {now}                     -> s813 watchdog: interrupt pending + turn running + 2.5 s without a
//                                   stream event since max(last event, interrupt) -> the turn ends,
//                                   an announced end (use-turn-watchdog)
// streamActivity                 -> watchdog heartbeat only (a claude-stream payload)
// resumed {lastTurnClosed}       -> the resume: unless he already typed, a closed history is a turn
//                                   end now (the B252 reference) with a 4 s settle; an open one is
//                                   activity now (use-resume-history)
// sessionEnd                     -> turn ends, interrupt pending cleared (no announce); B854: the
//                                   kept status is forgotten (a frozen screen publishes no more)
// externalEnd rewound            -> B215: an Esc before any reply rewound the turn; turn ends,
//                                   an announced end (use-interrupt-restore decides the rewind)
// externalEnd stranded           -> T1855: a send that never left the input line; ends a turn the
//                                   transport opened (use-stranded-send decides the stranding)
// externalEnd agentsGone         -> B491: the wait for background agents ended with no final record;
//                                   a quiet end (use-turn-watchdog decides from the screen)
// waitingAgents {n}              -> B491: a sub-turn ended with n agents pending; the turn goes on:
//                                   activity after the last end (handle-stream-event)
// turnOpened {at}                -> B491: a user record nobody typed opens a turn: its clock, the
//                                   first after a turn end only (handle-stream-event)
// sendConfirmed                  -> B853: Claude Code's record of his message came back (the
//                                   bubble's delivery evidence); only clears sendUnconfirmed
// sendStop                       -> B853: a stop (Esc) while the send is unconfirmed is held
//                                   (sendStopAt); a tick SEND_STOP_MS later with no sign ends the
//                                   turn quietly (see the B853 block); B877: the stop is kept for the
//                                   turn that message may still open
//
// Inputs decided outside, from what only the pane sees: `armsTurn` (the full-screen view state),
// `compacting` on a done row (the store's /compact flag), the rewind, stranding and agents-gone
// judgements.

import type { PtyStatus } from "@/lib/pty-activity";
import { statusElapsedMs } from "@/lib/pty-activity";
import { isStaleStatus, NO_SPINNER_CLOCK, SPINNER_TICK_GRACE_MS, stepSpinnerClock, type SpinnerClock } from "@/lib/stale-status";
import { screenEndsTurn } from "@/lib/screen-turn-done";

/** B317: how long a screen-seen turn end holds against the transcript's late records (O0010: the
 *  hold's rules live here alone; paneActivityStore reads them). */
export const SCREEN_END_HOLD_MS = 30_000;
/**
 * How long the repaint after a resume is allowed to look like activity. Claude Code redraws the
 * restored conversation in well under a second; the window is generous because the cost of being
 * wrong is asymmetric — too short brings the false "busy" back, too long only delays the first
 * honest busy state (which the operator's own send re-arms immediately, see `his input`).
 */
export const RESUME_SETTLE_MS = 4_000;
/** B337: a resume is confirmed by two heartbeats this far apart after the settle (a moving spinner). */
export const RESUME_CONFIRM_GAP_MS = 1000;
/** s813: an interrupt with this much quiet after it ends the turn (= use-turn-watchdog). */
export const INTERRUPT_CONFIRM_MS = 2_500;

export type TurnOpener = "send" | "screen" | "record";

export interface SessionState {
  inProgress: boolean;
  startedAt: number | null;
  /** s837 point 29: the screen's spinner opened this turn, so its leaving closes it. */
  parserArmed: boolean;
  /** B317: the start of the turn whose spinner the screen showed. */
  spinnerTurn: number | null;
  /** B317: the start of the screen-opened turn its spinner's leaving closed. */
  parserClosedTurn: number | null;
  /** B317 S1: the last done row on screen, and the one there when this turn's spinner came. */
  lastDoneRow: string | null;
  armDoneRow: string | null;
  /** B317 S2: this turn's spinner was the compaction row. */
  compactSeen: boolean;
  /** s839: a post-compact card is open (compact_boundary until the next assistant record). */
  compactCard: boolean;
  interruptPending: boolean;
  interruptSentAt: number;
  /** T607: the last stream event (watchdog). */
  lastStreamAt: number;
  /** = the store's lastActivityTs. */
  activityAt: number;
  /** = the store's lastEndTurnTs: the B252 reference. */
  lastEndAt: number;
  /** = the store's lastUserInputTs (the resume's guard). */
  userInputAt: number;
  /** = the store's resumeSettleUntil (0 = none). */
  resumeSettleUntil: number;
  /** B317: when the screen ended the turn (0 = not, or released). */
  screenEndAt: number;
  /** B317 M1: one stamp per result owed by a screen-ended turn, oldest first. */
  resultsOwedAt: number[];
  /** E27: the store's other turn fields (lastLiveTs, the B337 resume confirm, resumedEndTs, endSeq,
   *  waitingAgents, turnOpenedTs), modelled here so the store only writes them. */
  liveAt: number;
  resumeUnconfirmed: boolean;
  resumeConfirmAfter: number;
  resumeBeatAt: number;
  resumedEndAt: number;
  endSeq: number;
  waitingAgents: number;
  turnOpenedAt: number;
  /** B394: the spinner clock (last elapsed seen, when it last moved). */
  clock: SpinnerClock;
  /** B618: how the last turn ended, as Claude Code's own turn.complete said (Mizar's mod); null =
   *  not said (a turn running, or a session without the mod: the screen and transcript ended it). */
  endReason: TurnEndReason | null;
  /** B853: the turn his send opened has no sign from Claude Code yet (see the B853 block). */
  sendUnconfirmed: boolean;
  /** B854: the filtered status on screen now and when it was read, when it may arm a turn (null =
   *  none, a full-screen view opening, or a done row read since). */
  statusOnScreen: { status: PtyStatus; at: number } | null;
  /** B854: Claude Code's own queue is on screen now, and when it was last seen there (0 = never). */
  ccQueueOn: boolean;
  ccQueueSeenAt: number;
  /** B853: when he asked to stop that unconfirmed send (0 = not). */
  sendStopAt: number;
  /** When Claude Code first showed it had taken the last send (0 = not yet): its turn's first beat comes
   *  a moment later, and in between nothing else may be written. */
  sendTakenAt: number;
}

/** B618: turn.complete's reason (the mod API's TurnCompleteReason). */
export type TurnEndReason = "answer" | "aborted" | "refusal" | "error";

export type RecordKind = "result" | "assistant" | "user" | "localCommand" | "compactBoundary" | "promptRefused";

export type Signal =
  /** `screen` (B854): the pane's screen read when the record landed (null / absent = none read). */
  | { kind: "transcriptRecord"; record: RecordKind; now: number; trigger?: string | null; screen?: TurnEndScreen | null }
  /** B854: Claude Code's own queue (T1875) appeared on or left the screen. */
  | { kind: "ccQueue"; queued: boolean; now: number }
  | { kind: "streamActivity"; now: number }
  | { kind: "heartbeat"; now: number; stream?: boolean }
  /** `midTurn`: only the store's turn clock reads it (B250 B11). */
  | { kind: "userInput"; now: number; midTurn?: boolean }
  | { kind: "resumed"; now: number; lastTurnClosed: boolean }
  | { kind: "screenStatus"; status: PtyStatus | null; now: number; armsTurn?: boolean }
  | { kind: "screenLive"; now: number }
  | { kind: "screenDoneRow"; doneRow: string | null; now: number; compacting?: boolean }
  | { kind: "localSend"; now: number; msgId?: string; midTurn?: boolean }
  | { kind: "sendFailed"; now: number; msgId?: string; queued?: boolean }
  | { kind: "interrupt"; now: number }
  | { kind: "tick"; now: number }
  | { kind: "sessionEnd"; now: number }
  | { kind: "externalEnd"; how: "rewound" | "stranded" | "agentsGone"; now: number }
  | { kind: "waitingAgents"; n: number; now: number }
  /** B491: a user record that opens a turn nobody typed (a task notification), written `at`. */
  | { kind: "turnOpened"; at: number; now: number }
  /** B618: Claude Code's turn.complete for the main agent, by Mizar's mod - the end's data contract
   *  (measured 27-42 ms ahead of the screen, and right where the screen misreads a dialog). */
  | { kind: "modTurnEnd"; reason: TurnEndReason; now: number }
  /** B853: Claude Code's own record of his message (the bubble's delivery confirmation). */
  | { kind: "sendConfirmed"; now: number }
  /** B853: he asked to stop (Esc, the confirm card's Stop) while the send is unconfirmed. */
  | { kind: "sendStop"; now: number };

/** B854: what the screen shows as a turn-end record lands: a spinner row, a question or permission
 *  menu (the status reader stops at a menu, so the last status it published may be gone). */
export interface TurnEndScreen {
  status: boolean;
  menu: boolean;
}

export type EndHow =
  | "result"
  | "screen"
  | "spinnerGone"
  | "interrupt"
  | "sendFailed"
  | "sessionEnd"
  | "localCommand"
  | "compaction"
  | "refused"
  | "rewound"
  | "stranded"
  | "agentsGone"
  | "mod"
  | "sendStopped";

export type Effect =
  | { kind: "turnStarted"; at: number; how: TurnOpener }
  | { kind: "turnEnded"; how: EndHow }
  /** paneActivityStore: an announced end (quiet false) or a quiet end (quiet true). */
  | { kind: "announceEnd"; quiet: boolean }
  /** the turn ended on screen, its result is owed. */
  | { kind: "screenEnd" }
  /** the result of a screen-ended turn: write its done line only. */
  | { kind: "owedResult" }
  /** the status the spinner row shows after the B252 / B394 filter (null = none). */
  | { kind: "status"; status: PtyStatus | null };

export interface Step {
  state: SessionState;
  effects: Effect[];
}

export function initialSessionState(): SessionState {
  return {
    inProgress: false,
    startedAt: null,
    parserArmed: false,
    spinnerTurn: null,
    parserClosedTurn: null,
    lastDoneRow: null,
    armDoneRow: null,
    compactSeen: false,
    compactCard: false,
    interruptPending: false,
    interruptSentAt: 0,
    lastStreamAt: 0,
    activityAt: 0,
    lastEndAt: 0,
    userInputAt: 0,
    resumeSettleUntil: 0,
    screenEndAt: 0,
    resultsOwedAt: [],
    liveAt: 0,
    resumeUnconfirmed: false,
    resumeConfirmAfter: 0,
    resumeBeatAt: 0,
    resumedEndAt: 0,
    endSeq: 0,
    waitingAgents: 0,
    turnOpenedAt: 0,
    clock: NO_SPINNER_CLOCK,
    endReason: null,
    sendUnconfirmed: false,
    statusOnScreen: null,
    ccQueueOn: false,
    ccQueueSeenAt: 0,
    sendStopAt: 0,
    sendTakenAt: 0,
  };
}

/** E27: the store's turn fields, by the store's names - what its one sink `applyMarks` writes. */
export function turnMarks(s: SessionState) {
  return {
    lastActivityTs: s.activityAt,
    lastEndTurnTs: s.lastEndAt,
    lastUserInputTs: s.userInputAt,
    lastLiveTs: s.liveAt,
    resumeSettleUntil: s.resumeSettleUntil,
    resumedEndTs: s.resumedEndAt,
    resumeUnconfirmed: s.resumeUnconfirmed,
    resumeConfirmAfter: s.resumeConfirmAfter,
    resumeBeatTs: s.resumeBeatAt,
    screenEndAt: s.screenEndAt,
    resultsOwedAt: s.resultsOwedAt,
    endSeq: s.endSeq,
    waitingAgents: s.waitingAgents,
    turnOpenedTs: s.turnOpenedAt,
    endReason: s.endReason,
    sendUnconfirmed: s.sendUnconfirmed,
    sendStopAt: s.sendStopAt,
    sendTakenAt: s.sendTakenAt,
  };
}
export type TurnMarks = ReturnType<typeof turnMarks>;

/** E27: `s` with the store's turn fields (seeding a pane; a field written outside the machine). */
export function withMarks(s: SessionState, m: Partial<TurnMarks> | undefined): SessionState {
  return {
    ...s,
    activityAt: m?.lastActivityTs ?? 0,
    lastEndAt: m?.lastEndTurnTs ?? 0,
    userInputAt: m?.lastUserInputTs ?? 0,
    liveAt: m?.lastLiveTs ?? 0,
    resumeSettleUntil: m?.resumeSettleUntil ?? 0,
    resumedEndAt: m?.resumedEndTs ?? 0,
    resumeUnconfirmed: m?.resumeUnconfirmed ?? false,
    resumeConfirmAfter: m?.resumeConfirmAfter ?? 0,
    resumeBeatAt: m?.resumeBeatTs ?? 0,
    screenEndAt: m?.screenEndAt ?? 0,
    resultsOwedAt: m?.resultsOwedAt ?? [],
    endSeq: m?.endSeq ?? 0,
    waitingAgents: m?.waitingAgents ?? 0,
    turnOpenedAt: m?.turnOpenedTs ?? 0,
    endReason: m?.endReason ?? null,
    sendUnconfirmed: m?.sendUnconfirmed ?? false,
    sendStopAt: m?.sendStopAt ?? 0,
    sendTakenAt: m?.sendTakenAt ?? 0,
  };
}

/** The store entry holds exactly these turn fields. */
export function sameMarks(a: TurnMarks, b: Partial<TurnMarks> | undefined): boolean {
  return (Object.keys(a) as (keyof TurnMarks)[]).every((k) => a[k] === b?.[k]);
}

/** The two fields the hold reads, which a pane's machine state and its store entry both carry. */
type HoldFields = { screenEndAt?: number; resultsOwedAt?: readonly number[] } | undefined;

/** B317: the screen ended the turn and the transcript has not caught up yet. */
export function screenEndHeldAt(s: HoldFields, now: number): boolean {
  const at = s?.screenEndAt ?? 0;
  return at > 0 && now - at < SCREEN_END_HOLD_MS;
}

/** B317 review M1: the screen-ended turns whose `result` has not landed yet (unexpired stamps). */
export function owedResultsAt(s: HoldFields, now: number): number[] {
  return (s?.resultsOwedAt ?? []).filter((at) => now - at < SCREEN_END_HOLD_MS);
}

/** an announced end: the transcript's (or the launcher's) turn end. */
function announced(s: SessionState, now: number): SessionState {
  return { ...s, lastEndAt: now, activityAt: now, screenEndAt: 0, resumeUnconfirmed: false, endSeq: s.endSeq + 1, waitingAgents: 0 };
}

/** activity: held off by the screen-end hold (unless live) and by the resume settle. */
function activity(s: SessionState, now: number, live: boolean): SessionState {
  if (!live && screenEndHeldAt(s, now)) return s;
  // B337: inside the settle window the activity is the repaint of a closed history
  if (s.resumeSettleUntil && now < s.resumeSettleUntil) return s;
  s = { ...s, activityAt: now, screenEndAt: 0, ...(live ? { liveAt: now } : {}) };
  // B337: two heartbeats a second apart after the repaint confirm a running turn
  if (!s.resumeUnconfirmed || now < s.resumeConfirmAfter) return s;
  if (!s.resumeBeatAt) return { ...s, resumeBeatAt: now };
  return now - s.resumeBeatAt >= RESUME_CONFIRM_GAP_MS ? { ...s, resumeUnconfirmed: false, resumeBeatAt: 0 } : s;
}

/** a quiet end: the activity goes back to the last end, nothing is announced. */
function quietEnded(s: SessionState): SessionState {
  return s.activityAt > 0 || s.lastEndAt > 0 ? { ...s, activityAt: s.lastEndAt, waitingAgents: 0 } : s;
}

/** B317 M1: a screen-ended turn's `result` has not landed yet. */
export function resultOwedNow(s: HoldFields, now: number): boolean {
  return owedResultsAt(s, now).length > 0;
}

function ended(s: SessionState): SessionState {
  return { ...s, inProgress: false, startedAt: null };
}

// ---------------------------------------------------------------------------------------------
// B854 (QA on Claude Code 2.1.332): a message Claude Code takes from its own queue at a turn end
// starts the next turn on screen before the last one's `result` lands. That spinner was published
// while the old turn was open, so it armed nothing (a status arms only with no turn running), and
// it is published only on change - on 2.1.332 the row has no clock, so it never changes or beats.
// The `result` (or a local command's record) then ended the turn under a live spinner and the pane
// read idle until the next assistant record. A turn end with a status still on screen, not a stale
// one (B252; a ticking clock is never stale, B394), re-arms the turn as the screen's: its spinner
// leaving closes it (spinnerGone) and its done row ends it (B317), as for any screen-opened turn.
// The store gets activity after the end, so the header reads working too.
// Bounded to that case: a clockless row has no end but its leaving (no done row is read under it,
// it never beats), so a leftover row (B252) re-armed would read "working" for good and hold his
// next message as mid-turn. Only right after Claude Code's own queue was on screen (the message it
// takes at the turn end), with a spinner row and no menu on the screen read as the record lands
// (a turn paused on a question writes its turn_duration too), and never after the session ended.
// ---------------------------------------------------------------------------------------------
/** B854: how long after Claude Code's own queue left the screen a turn end may re-arm (the
 *  transcript's turn end lands seconds after the screen's, B317). */
const CC_QUEUE_REARM_MS = 15_000;

function rearmOnStatus(s: SessionState, now: number, effects: Effect[], screen: TurnEndScreen | null | undefined): SessionState {
  if (!s.statusOnScreen || s.inProgress || !screen?.status || screen.menu) return s;
  if (!s.ccQueueOn && !(s.ccQueueSeenAt > 0 && now - s.ccQueueSeenAt <= CC_QUEUE_REARM_MS)) return s;
  // its clock as read then (it is published only on change)
  const { status, at } = s.statusOnScreen;
  const ticking = now - s.clock.movedAt <= SPINNER_TICK_GRACE_MS;
  if (!ticking && isStaleStatus(status, at, s.lastEndAt)) return s;
  const startedAt = at - (statusElapsedMs(status.detail) ?? 0);
  const after = Math.max(now, s.lastEndAt + 1);
  effects.push({ kind: "turnStarted", at: startedAt, how: "screen" });
  return {
    ...s,
    inProgress: true,
    startedAt,
    parserArmed: true,
    parserClosedTurn: null,
    spinnerTurn: startedAt,
    armDoneRow: s.lastDoneRow,
    compactSeen: Boolean(status.compact),
    activityAt: after,
    turnOpenedAt: after,
  };
}

export function reduce(prev: SessionState, signal: Signal): Step {
  const effects: Effect[] = [];
  let s = prev;
  const endEffect = (how: EndHow) => {
    if (prev.inProgress) effects.push({ kind: "turnEnded", how });
  };

  switch (signal.kind) {
    case "localSend": {
      const now = signal.now;
      // a send into the running turn moves nothing, the watchdog clock included (B410 note)
      if (signal.midTurn && s.inProgress) break;
      s = { ...s, lastStreamAt: now, inProgress: true, startedAt: now, parserArmed: false, interruptPending: false };
      effects.push({ kind: "turnStarted", at: now, how: "send" });
      break;
    }
    case "userInput": {
      // B250 B11: a message into the running turn keeps that turn's clock
      const keep = signal.midTurn && s.userInputAt > s.lastEndAt;
      s = { ...s, userInputAt: keep ? s.userInputAt : signal.now, resumeSettleUntil: 0, resumeUnconfirmed: false, screenEndAt: 0 };
      break;
    }
    case "heartbeat":
      s = activity(s, signal.now, false);
      if (signal.stream) s = { ...s, lastStreamAt: signal.now };
      break;
    case "resumed": {
      const now = signal.now;
      // a late restore after his send does not re-arm the resume reading (B337 review N1)
      if (s.userInputAt > 0) break;
      // B854: a restored screen's status is not one this session drew
      s = { ...s, statusOnScreen: null };
      // B337: either way the busy reading needs a live heartbeat until the resume is confirmed
      s = { ...s, activityAt: now, resumeUnconfirmed: true, resumeConfirmAfter: now + RESUME_SETTLE_MS, resumeBeatAt: 0 };
      s = signal.lastTurnClosed
        ? { ...s, lastEndAt: now, resumedEndAt: now, resumeSettleUntil: now + RESUME_SETTLE_MS }
        : { ...s, resumeSettleUntil: 0 };
      break;
    }
    case "sendFailed": {
      endEffect("sendFailed");
      s = announced(ended(s), signal.now);
      effects.push({ kind: "announceEnd", quiet: false });
      break;
    }
    case "streamActivity":
      s = { ...s, lastStreamAt: signal.now };
      break;
    case "transcriptRecord": {
      const now = signal.now;
      s = { ...s, lastStreamAt: now };
      switch (signal.record) {
        case "result": {
          const owed = owedResultsAt(s, now);
          if (owed.length > 0) {
            const left = owed.slice(1);
            s = {
              ...s,
              resultsOwedAt: left,
              endSeq: s.endSeq + 1,
              ...(left.length === 0 && screenEndHeldAt(s, now) ? { screenEndAt: 0 } : {}),
            };
            effects.push({ kind: "owedResult" });
            break;
          }
          endEffect("result");
          s = announced({ ...ended(s), interruptPending: false }, now);
          effects.push({ kind: "announceEnd", quiet: false });
          s = rearmOnStatus(s, now, effects, signal.screen); // B854
          break;
        }
        case "assistant": {
          s = { ...activity(s, now, false), compactCard: false };
          if (!screenEndHeldAt(s, now) && !s.inProgress) {
            s = { ...s, inProgress: true, startedAt: now };
            effects.push({ kind: "turnStarted", at: now, how: "record" });
          }
          break;
        }
        case "user":
          break;
        case "localCommand":
          endEffect("localCommand");
          s = announced(ended(s), now);
          effects.push({ kind: "announceEnd", quiet: false });
          s = rearmOnStatus(s, now, effects, signal.screen); // B854
          break;
        case "compactBoundary": {
          endEffect("compaction");
          s = { ...ended(s), compactCard: true };
          const quiet = signal.trigger === "idle" || signal.trigger === "auto";
          s = quiet ? quietEnded(s) : announced(s, now);
          effects.push({ kind: "announceEnd", quiet });
          break;
        }
        case "promptRefused":
          endEffect("refused");
          s = announced(ended(s), now);
          effects.push({ kind: "announceEnd", quiet: false });
          break;
      }
      break;
    }
    case "screenLive":
      s = { ...activity(s, signal.now, true), lastStreamAt: signal.now };
      break;
    case "screenStatus": {
      const now = signal.now;
      const raw = signal.status;
      // B394: a spinner whose clock moves is live; B252: else a leftover (its clock started before
      // the last turn end) is no status
      const fed = stepSpinnerClock(s.clock, raw, now);
      s = { ...s, clock: fed.clock };
      const status = !fed.ticking && isStaleStatus(raw, now, s.lastEndAt) ? null : raw;
      effects.push({ kind: "status", status });
      s = { ...s, statusOnScreen: status && signal.armsTurn !== false ? { status, at: now } : null }; // B854
      if (status && !s.inProgress && signal.armsTurn !== false) {
        const startedAt = now - (statusElapsedMs(status.detail) ?? 0);
        s = { ...s, inProgress: true, startedAt, parserArmed: true, parserClosedTurn: null };
        effects.push({ kind: "turnStarted", at: startedAt, how: "screen" });
      }
      if (status && s.inProgress) {
        if (s.spinnerTurn !== s.startedAt) {
          s = { ...s, spinnerTurn: s.startedAt, armDoneRow: s.lastDoneRow, compactSeen: false };
        }
        if (status.compact) s = { ...s, compactSeen: true };
      }
      if (!status && s.parserArmed) {
        const wasIn = s.inProgress;
        s = { ...ended(s), parserArmed: false, parserClosedTurn: s.startedAt };
        if (wasIn) effects.push({ kind: "turnEnded", how: "spinnerGone" });
      }
      break;
    }
    case "screenDoneRow": {
      const now = signal.now;
      const doneRow = signal.doneRow;
      const ends = screenEndsTurn({
        doneRow,
        turnInProgress: s.inProgress,
        turnStartedAt: s.startedAt,
        spinnerTurn: s.spinnerTurn,
        parserClosedTurn: s.parserClosedTurn,
        armDoneRow: s.armDoneRow,
        compacting: s.compactSeen || s.compactCard || Boolean(signal.compacting),
      });
      // B854: a done row is read only with no status on screen
      if (doneRow) s = { ...s, lastDoneRow: doneRow, statusOnScreen: null };
      if (!ends) break;
      s = { ...s, spinnerTurn: null, parserClosedTurn: null };
      if (s.inProgress) {
        s = { ...ended(s), parserArmed: false };
        effects.push({ kind: "turnEnded", how: "screen" });
      }
      // the screen end: only a turn the store reads as open (activity after its last end) owes its
      // result; one its `result` already ended is not ended twice
      if (s.activityAt > s.lastEndAt) {
        s = {
          ...s,
          lastEndAt: now,
          activityAt: now,
          screenEndAt: now,
          resumeUnconfirmed: false,
          waitingAgents: 0,
          resultsOwedAt: [...owedResultsAt(s, now), now],
        };
        effects.push({ kind: "screenEnd" });
      }
      break;
    }
    case "interrupt":
      s = { ...s, interruptPending: true, interruptSentAt: signal.now };
      break;
    case "tick": {
      const now = signal.now;
      if (
        s.interruptPending &&
        s.inProgress &&
        now - Math.max(s.lastStreamAt, s.interruptSentAt) > INTERRUPT_CONFIRM_MS
      ) {
        endEffect("interrupt");
        s = announced({ ...ended(s), interruptPending: false }, now);
        effects.push({ kind: "announceEnd", quiet: false });
      }
      break;
    }
    case "sessionEnd":
      endEffect("sessionEnd");
      s = { ...ended(s), interruptPending: false, statusOnScreen: null }; // B854: statusOnScreen
      break;
    case "ccQueue":
      // B854: the last moment Claude Code's own queue was on screen
      if (signal.queued || s.ccQueueOn) s = { ...s, ccQueueOn: signal.queued, ccQueueSeenAt: signal.now };
      break;
    case "externalEnd": {
      if (signal.how === "stranded") {
        // only a turn the transport opened (use-stranded-send)
        if (!s.inProgress || s.parserArmed) break;
        endEffect("stranded");
        s = ended(s);
        break;
      }
      if (signal.how === "agentsGone") {
        endEffect("agentsGone");
        s = quietEnded(ended(s));
        effects.push({ kind: "announceEnd", quiet: true });
        break;
      }
      endEffect("rewound");
      s = announced({ ...ended(s), interruptPending: false }, signal.now);
      effects.push({ kind: "announceEnd", quiet: false });
      break;
    }
    case "waitingAgents": {
      if (signal.n <= 0) break;
      s = { ...s, waitingAgents: signal.n, activityAt: Math.max(signal.now, s.lastEndAt + 1) };
      break;
    }
    case "modTurnEnd": {
      // B618: Claude Code said the main agent's turn ended, and how. An interrupt ends as the
      // confirmed interrupt does; any other end as the screen's done row does (its `result` record,
      // owed, adds the done line when it lands). A turn already ended changes nothing but the reason.
      const now = signal.now;
      s = { ...s, endReason: signal.reason };
      if (signal.reason === "aborted") {
        if (!s.inProgress) break;
        endEffect("mod");
        s = announced({ ...ended(s), interruptPending: false, parserArmed: false, spinnerTurn: null, parserClosedTurn: null }, now);
        effects.push({ kind: "announceEnd", quiet: false });
        break;
      }
      s = { ...s, spinnerTurn: null, parserClosedTurn: null };
      if (s.inProgress) {
        s = { ...ended(s), parserArmed: false, interruptPending: false };
        effects.push({ kind: "turnEnded", how: "mod" });
      }
      if (s.activityAt > s.lastEndAt) {
        s = {
          ...s,
          lastEndAt: now,
          activityAt: now,
          screenEndAt: now,
          resumeUnconfirmed: false,
          waitingAgents: 0,
          resultsOwedAt: [...owedResultsAt(s, now), now],
        };
        effects.push({ kind: "screenEnd" });
      }
      break;
    }
    case "turnOpened": {
      // B491: only the first such record after a turn end - never one his send opened, nor a late
      // record of the screen-end hold or the resume settle; it sets the clock (busy comes from work)
      const now = signal.now;
      if (s.lastEndAt <= 0 || s.userInputAt > s.lastEndAt || s.turnOpenedAt > s.lastEndAt) break;
      if (screenEndHeldAt(s, now) || (s.resumeSettleUntil && now < s.resumeSettleUntil)) break;
      s = { ...s, turnOpenedAt: Math.min(Math.max(signal.at, s.lastEndAt + 1), now) };
      break;
    }
  }
  // B618: a new turn has no end reason yet
  if (s.endReason !== null && effects.some((e) => e.kind === "turnStarted")) s = { ...s, endReason: null };
  s = sendUnconfirmedStep(prev, s, signal, effects);
  return { state: s, effects };
}

// ---------------------------------------------------------------------------
// B853: a send Claude Code has not taken yet.
//
// A send opens its turn at once (the transport's turn, T328), but until Claude Code shows the
// message (1-3 s; for good when it never draws the paste) nothing says it works. While no sign of
// it has come, the turn is `sendUnconfirmed`: the store does not derive "busy" from it (so the next
// send is no mid-turn one), the spinner row says a quiet "Sending…" (no verb, no clock, no "esc to
// interrupt"), the header says "sending", and an Esc is held until Claude Code works (no
// interrupt_session to an idle Claude Code). Set by a send that opens a turn from idle (or after a
// send that was itself unconfirmed) - not by one into a turn Claude Code is running, whatever its
// midTurn flag (the B811 drain, an external message, /init); cleared by Claude Code's first sign - a
// spinner on its screen (a status after the B252 filter, a live beat), a user or assistant record of
// the session, the bubble's delivery confirmation, or a turn opened by the screen or a record - and
// by any end of the turn.
//
// A stop while it is set (sendStop) is held, not sent: the pane sends the interrupt once a sign
// clears the flag with the turn running. Every new send drops a held stop (it was for the message
// before). With no sign SEND_STOP_MS after the stop, the next tick ends the turn quietly - nothing
// of Claude Code's runs, so there is nothing to interrupt and no turn to announce. B877: the message
// may be written and only slow to show (a busy computer: 6-9 s), so the stop is kept a while past the
// quiet end: a turn Claude Code opens meanwhile takes it. One not written yet (the backend holds it up
// to 30 s for Claude Code's first prompt) is stopped there: `stop_held_sends`, then sendFailed.
// ---------------------------------------------------------------------------

/** B853: how long a held stop waits for Claude Code's first sign before the turn ends locally. */
export const SEND_STOP_MS = 3_000;
/** B877: how long a stop waits for the turn of a message Claude Code is slow to show. Short: a turn
 *  something else opens in that time would take the stop too. */
export const SEND_STOP_KEPT_MS = 12_000;

function sendUnconfirmedStep(prev: SessionState, s: SessionState, signal: Signal, effects: Effect[]): SessionState {
  if (signal.kind === "sendStop") {
    return s.inProgress && s.sendUnconfirmed && !s.sendStopAt ? { ...s, sendStopAt: signal.now } : s;
  }
  if (signal.kind === "tick" && s.inProgress && s.sendUnconfirmed && s.sendStopAt > 0 && signal.now - s.sendStopAt >= SEND_STOP_MS) {
    effects.push({ kind: "turnEnded", how: "sendStopped" }, { kind: "announceEnd", quiet: true });
    return { ...quietEnded(ended(s)), parserArmed: false, interruptPending: false, sendUnconfirmed: false };
  }
  if (!prev.inProgress && !s.inProgress && s.sendStopAt > 0) {
    const over = signal.kind === "sendFailed" || signal.kind === "sessionEnd" || (signal.kind === "tick" && signal.now - s.sendStopAt >= SEND_STOP_KEPT_MS);
    return over ? { ...s, sendStopAt: 0 } : s;
  }
  const unconfirmed = sendUnconfirmedAfter(prev, s, signal, effects);
  const stopAt = unconfirmed && signal.kind !== "localSend" ? s.sendStopAt : 0;
  if (unconfirmed === s.sendUnconfirmed && stopAt === s.sendStopAt) return s;
  const takenAt = s.sendUnconfirmed && !unconfirmed && s.inProgress ? signal.now : unconfirmed ? 0 : s.sendTakenAt;
  return { ...s, sendUnconfirmed: unconfirmed, sendStopAt: stopAt, sendTakenAt: takenAt };
}

function sendUnconfirmedAfter(prev: SessionState, s: SessionState, signal: Signal, effects: readonly Effect[]): boolean {
  if (!s.inProgress) return false;
  const started = effects.find((e) => e.kind === "turnStarted");
  if (started) return started.how === "send" && (!prev.inProgress || prev.sendUnconfirmed);
  switch (signal.kind) {
    case "screenStatus":
      return s.sendUnconfirmed && !effects.some((e) => e.kind === "status" && e.status !== null);
    case "screenLive":
    case "sendConfirmed":
      return false;
    case "transcriptRecord":
      return s.sendUnconfirmed && signal.record !== "user" && signal.record !== "assistant";
    default:
      return s.sendUnconfirmed;
  }
}
