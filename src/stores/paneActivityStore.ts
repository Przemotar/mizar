// T302b session 123: a 3-state model busy/ready/idle.
//
// Per-tab activity tracking -- when the last stream-json chunk arrived
// (busy detection) + when the last `result` event with `stop_reason: end_turn` arrived
// (the ready-transition trigger). State derivation lives in `derivePaneState()`:
//
//   - busy   = activity newer than the last end_turn (a turn in progress; B317: no 500 ms grace)
//   - ready  = lastActivityTs idle >1s AND lastEndTurnTs > lastActivityTs
//             (the stream ended with stop_reason: end_turn -- claude is waiting)
//   - idle   = ready >5min ago with no user input (auto-fade)
//
// spawning/error/ended map through tab.status by default -- this store
// only covers active "ready" sessions in the PTY+SDK sense.

import type { TurnEndReason } from "@/lib/session-machine";
import { create } from "zustand";
import type { TurnMarks } from "@/lib/session-machine";

export type PaneStateKind = "spawning" | "busy" | "ready" | "idle" | "ended" | "error";

export interface PaneActivity {
  /** Last PTY data chunk timestamp (ms epoch). */
  lastActivityTs: number;
  /** Last `result` event with `stop_reason: end_turn` -- the "claude finished" milestone. */
  lastEndTurnTs: number;
  /** Last user input timestamp (ms epoch) — keep ready state alive. */
  lastUserInputTs: number;
  /**
   * s837 point 21 — until this moment (ms epoch) the pane is RESUMING: its history says the last
   * turn was closed, and the activity arriving now is Claude Code repainting that history into the
   * terminal, not a turn. Without it the first heartbeat off the replayed screen read as "a turn is
   * in progress" (lastEndTurnTs was 0 in a freshly started launcher) and the owner's first message
   * after `--resume` sat in the queue for the whole 10-minute busy cap. 0 = not resuming.
   */
  resumeSettleUntil?: number;
  /** B640: the end stamp a RESUME wrote (a closed history reads idle) - not a turn that ended now:
   *  no "finished its turn" sound or toast for it. */
  resumedEndTs?: number;
  /**
   * B337: the pane was resumed and nothing since has confirmed a turn (real work on screen, his
   * send, a turn's end). While set, busy needs a heartbeat within `RESUME_QUIET_MS` unless silence
   * is expected: the history's "last turn open" reading is a guess (a local command's records end a
   * history with no turn end), and one stray heartbeat must not read as a 10-minute turn.
   */
  resumeUnconfirmed?: boolean;
  /** B337: heartbeats count as confirmation only from this moment (ms epoch): the repaint of the
   *  restored history comes first. */
  resumeConfirmAfter?: number;
  /** B337: the first counted heartbeat; a second one >= `RESUME_CONFIRM_GAP_MS` later is real work
   *  (a moving spinner), and the resume is confirmed. 0 = none yet. */
  resumeBeatTs?: number;
  /** B337: silence is expected on this pane right now (a card waits for him, or Claude Code's
   *  static "Waiting for N background agents" row is up) - StreamView's turn watchdog sets it. */
  quietExpected?: boolean;
  /**
   * B135 (owner 2026-10-12: "the session waits for its subagent, not for my decision - that should
   * be a different state"): how many of this session's background jobs (subagents, background
   * commands) are still running. While any is, a finished turn is not his turn - Claude Code
   * continues by itself when the job reports back.
   */
  backgroundRunning?: number;
  /** B245: how many of those are subagents (the rest are background commands) - the words differ. */
  backgroundAgents?: number;
  /** B250 B13: his `/compact` runs - the header says "compacting", not "working". */
  compacting?: boolean;
  /**
   * B317: when Claude Code's screen ended the turn (its done line above the prompt box after this
   * turn's spinner), ms epoch; 0 = not. Claude Code writes the turn's last transcript records seconds
   * after that repaint: for `SCREEN_END_HOLD_MS` those records do not re-open the turn. What starts
   * the next turn (his send, a tray drain, a live spinner beat) clears it.
   */
  screenEndAt?: number;
  /**
   * B317 review M1: the `result`s still owed by turns the screen ended. The next turn may already
   * run when one lands (a tray drain fires as the pane reads ready): an owed result only writes its
   * done line (an owed result) and never ends the turn that runs now. One stamp per owed result
   * (its screen end, ms epoch), oldest first; only the transcript's `result` takes one down, and
   * each expires `SCREEN_END_HOLD_MS` after its own screen end (re-check: a single count restarted
   * by every screen end never expired, and later ate the result of a turn the screen did not end).
   */
  resultsOwedAt?: number[];
  /** B317 review S5: every transcript turn end, owed ones included (the B158 artifact reload). */
  endSeq?: number;
  /** B491: when a turn nobody typed began (a task notification, a monitor event, another agent's
   *  message: its user record), ms epoch - the header's "working" clock for a turn he did not send.
   *  Only the first such record after a turn end counts; 0 / absent = none. */
  turnOpenedTs?: number;
  /** B618: how the last turn ended (Mizar's mod; null = not said). */
  endReason?: TurnEndReason | null;
  /**
   * B491 (coordinator's decision 2026-11-08): Claude Code waits for this many background agents
   * inside the turn (a sub-turn ended with `pendingBackgroundAgentCount` > 0; its screen shows the
   * static `Waiting for N background agents to finish` row, no heartbeat). Its own state: it reads
   * as working (no 10-minute cap), names the agents, and does not block B13's direct send to a
   * subagent. Cleared by the turn's real end (announced, on screen or quiet), so by the
   * final result, an interrupt, the screen fallback, and the session's end (`clear`). 0 / absent = none.
   */
  waitingAgents?: number;
  /** B491 review (6): when Claude Code's spinner last moved (a live beat, ms epoch) - a sub-turn runs. */
  lastLiveTs?: number;
  /** B853: his send opened the turn and Claude Code has shown no sign of it yet (session-machine's
   *  B853 block): not "busy" - the next send is no mid-turn one, the header says "sending". */
  sendUnconfirmed?: boolean;
  /** B853: when he asked to stop that send (held until Claude Code's first sign; 0 = not). */
  sendStopAt?: number;
  /** When Claude Code first showed it had taken that send (0 = not yet). */
  sendTakenAt?: number;
}

/** B491 review (6): how recent a spinner beat must be for a sub-turn to count as running. */
export const LIVE_FRESH_MS = 3_000;

/** B491: the turn waits for background agents (`waitingAgents`). */
export function waitingForAgents(activity: PaneActivity | undefined): boolean {
  return (activity?.waitingAgents ?? 0) > 0;
}



/**
 * B337: a resumed pane whose turn nothing has confirmed yet holds busy only this long after the last
 * heartbeat - unless silence is expected (background jobs running, a card or the "Waiting for N
 * background agents" row on screen). The cap is SHORT on purpose and lasts only until the resume is
 * confirmed: two heartbeats `RESUME_CONFIRM_GAP_MS` apart after the settle window (a spinner whose
 * elapsed moves), his send, or a turn's end. From then on the 10-minute rule holds, so a confirmed
 * turn keeps busy through its silent gaps (a long foreground shell command, a tool gap; B228).
 */
export const RESUME_QUIET_MS = 8000;

/** From Claude Code taking a message to the first beat of its turn (0.4 s and less, seen; a slow PC more). */
const SEND_TAKEN_MS = 3000;

/** A turn with no sign of life this long is no turn any more (a hung one must not hold the pane). */
const TURN_QUIET_CAP_MS = 10 * 60 * 1000;

interface PaneActivityState {
  byTab: Record<string, PaneActivity>;
  /** s813: a TUI menu (AUQ / resume dialog) is on this pane's screen — any launcher-sent CR would
   *  blindly answer it, so auto-sends (queue drain) must hold until the user answers. */
  menuOpenByTab: Record<string, boolean>;
  /** B250 M2: the open menu is one of Claude Code's start-up questions (trust, a new MCP server,
   *  resume): a message typed now waits for the session instead of being refused. */
  startupDialogByTab: Record<string, boolean>;
  /** B323: the screen on this pane is a read-only report (Claude Code's /usage, /cost) or, B324, the
   *  /plugin and (B358 c) /feedback screens he opened himself: it holds the screen like a menu (a drained CR would land in
   *  it), but Claude Code asks him nothing - no "question", no warmth, no decision sound. Read
   *  through `asksDecision`. */
  reportOnlyByTab: Record<string, boolean>;
  /** E27: the pane's turn fields as session-machine computed them (pane-machine's `turnSignal` is
   *  the one writer): the store decides nothing about a turn, it only holds what the machine says. */
  applyMarks: (tabId: string, marks: TurnMarks) => void;
  setMenuOpen: (tabId: string, open: boolean, startup?: boolean, reportOnly?: boolean) => void;
  /** B337: silence is expected on this pane (a card, the waiting-for-background row). */
  setQuietExpected: (tabId: string, on: boolean) => void;
  /** B135: the count of this session's background jobs still running. */
  setBackgroundRunning: (tabId: string, n: number, agents?: number) => void;
  /** B250 B13: a `/compact` he sent is running (true) or done (false). */
  setCompacting: (tabId: string, on: boolean) => void;
  clear: (tabId: string) => void;
}

/** B323: a menu on this pane's screen that waits for his answer (a question, a permission, a plan)
 *  - the "question" state, its warmth and its sound. A read-only report and, B324 / B358 (c), the
 *  /plugin and /feedback screens he opened himself hold the screen (`menuOpenByTab`) without asking. */
export function asksDecision(
  s: { menuOpenByTab: Record<string, boolean>; reportOnlyByTab?: Record<string, boolean> },
  tabId: string,
): boolean {
  return Boolean(s.menuOpenByTab[tabId]) && !s.reportOnlyByTab?.[tabId];
}

/** A pane with no stamps yet. */
const NONE: PaneActivity = { lastActivityTs: 0, lastEndTurnTs: 0, lastUserInputTs: 0 };

export const usePaneActivityStore = create<PaneActivityState>((set) => ({
  byTab: {},
  menuOpenByTab: {},
  startupDialogByTab: {},
  reportOnlyByTab: {},
  applyMarks: (tabId, marks) => set((state) => ({ byTab: { ...state.byTab, [tabId]: { ...(state.byTab[tabId] ?? NONE), ...marks } } })),
  setBackgroundRunning: (tabId, n, agents = 0) => {
    set((state) => {
      const prev = state.byTab[tabId] ?? NONE;
      if ((prev.backgroundRunning ?? 0) === n && (prev.backgroundAgents ?? 0) === agents) return state;
      return { byTab: { ...state.byTab, [tabId]: { ...prev, backgroundRunning: n, backgroundAgents: agents } } };
    });
  },
  setCompacting: (tabId, on) => {
    set((state) => {
      const prev = state.byTab[tabId];
      if (!prev && !on) return state;
      if (Boolean(prev?.compacting) === on) return state;
      const base = prev ?? NONE;
      return { byTab: { ...state.byTab, [tabId]: { ...base, compacting: on } } };
    });
  },
  setQuietExpected: (tabId, on) => {
    set((state) => {
      const prev = state.byTab[tabId];
      if (!prev || Boolean(prev.quietExpected) === on) return state;
      return { byTab: { ...state.byTab, [tabId]: { ...prev, quietExpected: on } } };
    });
  },
  setMenuOpen: (tabId, open, startup = false, reportOnly = false) => {
    set((state) => {
      const isStartup = open && startup;
      const isReport = open && reportOnly;
      if (
        (state.menuOpenByTab[tabId] ?? false) === open &&
        (state.startupDialogByTab[tabId] ?? false) === isStartup &&
        (state.reportOnlyByTab[tabId] ?? false) === isReport
      ) {
        return state; // no-op, no re-render
      }
      const next = { ...state.menuOpenByTab };
      if (open) next[tabId] = true;
      else delete next[tabId];
      const nextStartup = { ...state.startupDialogByTab };
      if (isStartup) nextStartup[tabId] = true;
      else delete nextStartup[tabId];
      const nextReport = { ...state.reportOnlyByTab };
      if (isReport) nextReport[tabId] = true;
      else delete nextReport[tabId];
      return { menuOpenByTab: next, startupDialogByTab: nextStartup, reportOnlyByTab: nextReport };
    });
  },
  clear: (tabId) => {
    set((state) => {
      const next = { ...state.byTab };
      delete next[tabId];
      const nextMenu = { ...state.menuOpenByTab };
      delete nextMenu[tabId];
      const nextStartup = { ...state.startupDialogByTab };
      delete nextStartup[tabId];
      const nextReport = { ...state.reportOnlyByTab };
      delete nextReport[tabId];
      return { byTab: next, menuOpenByTab: nextMenu, startupDialogByTab: nextStartup, reportOnlyByTab: nextReport };
    });
  },
}));

/**
 * Derive the 3-state from PaneActivity + tab status. The `now` parameter lets the UI
 * call this on every setInterval tick (instead of an inline Date.now(),
 * so React re-renders in a controlled way).
 */
export function derivePaneState(
  tabStatus: "spawning" | "ready" | "ended" | "error",
  activity: PaneActivity | undefined,
  now: number,
): PaneStateKind {
  if (tabStatus === "spawning") return "spawning";
  if (tabStatus === "error") return "error";
  if (tabStatus === "ended") return "ended";

  // tab.status === "ready" -- derive busy/ready/idle from activity
  if (!activity || activity.lastActivityTs === 0) {
    // A fresh session that has not written yet -- ready by default (waiting for user input)
    return "ready";
  }

  // s837 point 21 — a pane resumed onto a CLOSED turn is ready, whatever the repaint looks like.
  // The activity heartbeats arriving in this window come from Claude Code redrawing the restored
  // conversation; reading them as a turn is how the owner's first message after `--resume` was
  // queued instead of sent.
  if (activity.resumeSettleUntil && now < activity.resumeSettleUntil) return "ready";

  const sinceLastActivity = now - activity.lastActivityTs;
  const sinceLastEndTurn = now - activity.lastEndTurnTs;

  // busy: a recent chunk (<500ms) OR a turn is IN PROGRESS — the last activity is AFTER the last
  // end-turn, so claude started a turn that hasn't finished (a turn end sets both stamps equal, so this
  // is false once a turn ends). Capped so a hung turn doesn't trap the pane busy forever. Holds "busy"
  // through tool-execution gaps (Bash running, no spinner, no stream events) so a message sent mid-turn
  // reliably ENQUEUES instead of slipping a direct write + an out-of-order optimistic bubble (s256 #13).
  // B337: except on a resumed pane nothing has confirmed yet: there only a heartbeat within
  // RESUME_QUIET_MS holds busy, unless silence is expected (background jobs, a card, the
  // waiting-for-background row). Once confirmed (two moving-spinner beats, his send, a turn's
  // end) the gaps are held again as above.
  // B491: the wait for background agents is a running turn with a static screen: no cap.
  if (waitingForAgents(activity)) return "busy";
  // B853: a send Claude Code has not taken yet is no running turn (its own heartbeat moved the
  // activity): nothing reads "working" and the next send goes as a new message.
  if (activity.sendUnconfirmed) return "ready";
  const turnInProgress = activity.lastActivityTs > activity.lastEndTurnTs;
  const quietOk = (activity.backgroundRunning ?? 0) > 0 || Boolean(activity.quietExpected);
  const quietCap = activity.resumeUnconfirmed && !quietOk ? RESUME_QUIET_MS : TURN_QUIET_CAP_MS;
  // B317: no "recent chunk" grace on its own: activity newer than the last end IS a turn in
  // progress (above), and a turn that just ended (a turn end writes both stamps equal) read busy
  // for 500 ms more - the header said "working" past Claude Code's done line until the next tick.
  if (turnInProgress && sinceLastActivity < quietCap) {
    return "busy";
  }

  // idle: end_turn was >5 min ago (and the user is not actively typing)
  const sinceLastUserInput = now - activity.lastUserInputTs;
  if (
    activity.lastEndTurnTs > 0 &&
    sinceLastEndTurn > 5 * 60 * 1000 &&
    sinceLastUserInput > 5 * 60 * 1000
  ) {
    return "idle";
  }

  // ready: claude has finished (or never started) and is waiting
  return "ready";
}

/**
 * B853: busy, or a send Claude Code has not taken yet. For the guards that must not act on a
 * message in flight (a held slash command, the broadcast, the close and update guards, the status
 * API); the pane's own state word stays `derivePaneState`'s.
 */
export function busyOrSending(
  tabStatus: "spawning" | "ready" | "ended" | "error",
  activity: PaneActivity | undefined,
  now: number,
): boolean {
  if (derivePaneState(tabStatus, activity, now) === "busy") return true;
  // taken, and its turn has shown nothing yet: "ready" for a moment sent the next held message on top
  const taken = activity?.sendTakenAt ?? 0;
  if (tabStatus === "ready" && activity && taken > activity.lastEndTurnTs && now - taken < SEND_TAKEN_MS) return true;
  // B882: a message Claude Code never took ends like a turn gone silent, or it held back a close and
  // an update for good
  return tabStatus === "ready" && Boolean(activity?.sendUnconfirmed) && now - activity!.lastUserInputTs < TURN_QUIET_CAP_MS;
}

/** The pane's state for whoever writes into the session or ends it: a message still being sent is
 *  "busy" (B876 B881). `derivePaneState` is for what is shown. */
export function writeState(
  tabStatus: "spawning" | "ready" | "ended" | "error",
  activity: PaneActivity | undefined,
  now: number,
): PaneStateKind {
  return busyOrSending(tabStatus, activity, now) ? "busy" : derivePaneState(tabStatus, activity, now);
}
