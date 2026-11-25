// s837 point 28 — when does a status line on the terminal screen count as EVIDENCE OF WORK?
//
// The pane's busy state is driven by a heartbeat read off the hidden terminal buffer. The old rule
// was "a status line is on screen (and something changed in the last 3 s)" — which is not a rule
// about work, it is a rule about PIXELS. Anything that repaints the screen prints status lines
// again: docking the raw-terminal tile resizes the real PTY (measured live, s837: the hidden buffer
// went 200x50 -> 72x38 the moment the tile opened), `--resume` replays the whole conversation, and
// a replayed conversation is full of lines the parser reads as a status
// (`extractStatusFromLines` returns one for a bare `● Reading 2 files…` anywhere on screen).
// One such frame is enough: the heartbeat moves `lastActivityTs` past `lastEndTurnTs`, and
// `derivePaneState` then calls the pane busy for its 10-minute cap — so the operator's next message
// goes to the queue instead of to Claude.
//
// The honest rule, and the one implemented here: work is a status line that MOVES. Claude Code
// reprints its spinner every second with a new elapsed, so a real turn changes the line constantly;
// a painted frame repeats itself. Therefore:
//
//   * the same line as the previous frame  -> no beat (a frozen/repainted screen)
//   * a line appearing where there was none -> no beat, only a new baseline (this is what a repaint
//     or a replay looks like from the first frame; a real turn beats one tick later, when the
//     elapsed moves — and the operator's own send marks the pane busy immediately anyway)
//   * a line that differs from the previous frame -> BEAT
//   * anything inside the quiet window after a repaint event -> no beat, baseline only
//
// Generic: no session, no component, no app identity — a key, a clock and a verdict.

/** How long after a screen-repainting event (tile dock/close/resize, resume) frames are treated as
 *  paint rather than work. Claude Code redraws in well under a second; the margin is deliberate
 *  because the costs are asymmetric — too short brings the false "busy" back, too long only delays
 *  an honest busy state by one spinner tick. */
export const REPAINT_QUIET_MS = 1500;

export interface HeartbeatState {
  /** the status key of the previous frame; null = that frame carried no status line */
  lastKey: string | null;
  /** epoch ms until which every frame counts as paint, not work */
  quietUntil: number;
}

/** A heartbeat that starts quiet: the first frames after a terminal is attached are its paint. */
export function createHeartbeatState(now: number): HeartbeatState {
  return { lastKey: null, quietUntil: now + REPAINT_QUIET_MS };
}

/** Something repainted the whole screen (tile docked/closed/resized, session resumed). */
export function noteRepaint(state: HeartbeatState, now: number, quietMs = REPAINT_QUIET_MS): void {
  state.quietUntil = now + quietMs;
  state.lastKey = null;
}

/**
 * Feed one frame's status key (null = no status line on screen). Returns true when this frame is
 * evidence that a turn is running. Mutates `state` — one heartbeat per terminal, read 10x/s.
 */
export function beatOnStatusFrame(
  state: HeartbeatState,
  key: string | null,
  now: number,
): boolean {
  if (key === null) {
    state.lastKey = null;
    return false;
  }
  const previous = state.lastKey;
  state.lastKey = key;
  if (now < state.quietUntil) return false;
  if (previous === null) return false;
  return key !== previous;
}
