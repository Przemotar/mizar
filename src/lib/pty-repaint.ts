// T1755 — the ONE thing a blind parser buffer can still do: ask Claude Code to draw the screen again.
//
// The failure this closes is structural, not a parsing mistake (KNOWN_ISSUES O5, measured on the raw
// bytes): Claude Code repaints DIFFERENTIALLY — absolute row/column addressing, cursor-forward
// instead of spaces, and only the cells it believes changed. A buffer that diverged from the real
// terminal once is therefore never healed by more output; it keeps a permanent partial screen, and
// with a question open that is the owner's scar — the banner "the launcher cannot read this menu"
// over rows smeared from two different questions (s843 14:24).
//
// A resize is the one event that makes the CLI redraw EVERYTHING (SIGWINCH), and the launcher
// already owns it (`ptyResize`, s836 point 3). So when a settled frame carries a menu no parser can
// read, the pane nudges the PTY one row and back: the redraw refills the buffer, and the next poll
// reads a screen that was actually on the terminal.
//
// Why it is gated this tightly:
//   · only on a SETTLED frame that LOOKS like a menu and parsed to nothing — a resize mid-turn is
//     cheap but not free (the CLI redraws, the tmux window follows), so it is spent only when the
//     alternative is a card the owner cannot use;
//   · at most `MAX_ATTEMPTS` per screen shape — if two redraws did not help, the shape is genuinely
//     unknown to the parsers and the fallback card is the honest answer, not a resize loop;
//   · never more often than `COOLDOWN_MS`, so a screen that keeps changing cannot turn this into a
//     resize storm.
//
// The decision is a pure function so the gating is tested rather than watched.

export const REPAINT_COOLDOWN_MS = 8_000;
export const REPAINT_MAX_ATTEMPTS = 2;

export interface RepaintState {
  /** the unreadable screen shape this state is counting attempts for */
  shape: string;
  attempts: number;
  lastRequestAt: number;
}

export const REPAINT_INITIAL: RepaintState = { shape: "", attempts: 0, lastRequestAt: 0 };

export interface RepaintInput {
  /** the menu-relevant screen key (see `menuFrameKey`) of the frame that could not be parsed */
  shape: string;
  /** true only for a settled frame that looks like a menu and produced no drivable menu */
  unreadable: boolean;
  now: number;
}

/** The decision plus the state to keep. `request: false` leaves the state untouched except for a
 *  shape change, which resets the attempt count (a new screen deserves its own attempts). */
export function nextRepaint(
  state: RepaintState,
  input: RepaintInput,
): { request: boolean; state: RepaintState } {
  if (!input.unreadable) return { request: false, state };
  const sameShape = state.shape === input.shape;
  const attempts = sameShape ? state.attempts : 0;
  if (attempts >= REPAINT_MAX_ATTEMPTS) {
    return { request: false, state: { shape: input.shape, attempts, lastRequestAt: state.lastRequestAt } };
  }
  if (input.now - state.lastRequestAt < REPAINT_COOLDOWN_MS) {
    return { request: false, state: { shape: input.shape, attempts, lastRequestAt: state.lastRequestAt } };
  }
  return { request: true, state: { shape: input.shape, attempts: attempts + 1, lastRequestAt: input.now } };
}

/** The nudge itself: one row off the current grid, then back. Rows, not columns — a column change
 *  reflows every wrapped line in the emulator on the way there, which is the opposite of what a
 *  clean re-read needs. Two separate writes with a gap, for the same reason the AUQ key plans are
 *  (`runAuqPlan`): the CLI must be given time to finish the first redraw. */
export async function requestFullRepaint(
  sessionId: string,
  cols: number,
  rows: number,
  resize: (sessionId: string, cols: number, rows: number) => Promise<void>,
  waitMs = 120,
): Promise<void> {
  await resize(sessionId, cols, Math.max(10, rows - 1));
  await new Promise((r) => setTimeout(r, waitMs));
  await resize(sessionId, cols, rows);
}

/** B41: how long after a backlog replay the one full redraw is asked for. */
export const REPLAY_REPAINT_DELAY_MS = 800;

/**
 * B41 (owner report 2026-10-01 09:21) - after a launcher update a session idle for hours showed a
 * running turn ("Wibbling… 13m", the long-turn warning) until the raw terminal was opened. The
 * pane re-attached to the live session host and replayed its backlog - capped at 2 MB, so it starts
 * mid-stream, and drawn at today's size, not the sizes the history was drawn at. Claude Code
 * repaints differentially (O5), so the replayed buffer kept rows it had long since erased, an old
 * spinner among them; nothing repaints an idle session. The raw terminal's resize was what made
 * Claude Code redraw everything. A replay that wrote anything is now followed by that redraw, once.
 * Returns a cancel function.
 */
export function scheduleReplayRepaint(
  replayedBytes: number,
  repaint: () => Promise<void>,
  setTimer: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h: unknown) => void = (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
): () => void {
  if (replayedBytes <= 0) return () => {};
  const handle = setTimer(() => {
    void repaint().catch((e) => console.warn("PtyLiveStatus: replay repaint failed", e));
  }, REPLAY_REPAINT_DELAY_MS);
  return () => clearTimer(handle);
}
