// B252 (owner 2026-10-19, a shot: "Creating… (7m 49s · esc to interrupt)", an old tool preview and
// the "running a long time" banner under a turn that had ended at 12:03 - gone once he opened the
// raw terminal): the hidden buffer the parsers read can keep a FINISHED turn's spinner row (Claude
// Code repaints differentially, so rows it never rewrites stay), and the pane read it as a new turn.
// A spinner whose own clock says it started before the transcript's last turn end cannot be a new
// turn: it is that turn's leftover. One without a clock (a bare "Running stop hooks…") is judged as
// before.

import { statusElapsedMs, type PtyStatus } from "@/lib/pty-activity";

/** How far a status's start may fall before the turn end and still count as new (clock rounding:
 *  the row shows whole seconds and the poll runs 10 times a second). */
export const STALE_STATUS_SLACK_MS = 3_000;

export function isStaleStatus(status: PtyStatus | null, now: number, lastEndTurnTs: number): boolean {
  if (!status || lastEndTurnTs <= 0) return false;
  const elapsed = statusElapsedMs(status.detail);
  if (elapsed === null || elapsed <= 0) return false;
  return now - elapsed < lastEndTurnTs - STALE_STATUS_SLACK_MS;
}

/** B394: how long after its clock last moved a spinner still counts as ticking (the row shows whole
 *  seconds; one missed repaint must not drop it). */
export const SPINNER_TICK_GRACE_MS = 2_500;

/**
 * B394 (seen in the B390 gate shot, 2026-11-01): Claude Code writes the turn's last assistant record
 * before its Stop hooks run, so "✽ Gusting… (running Stop hook · 10s · …)" started before the
 * transcript's turn end and B252 would call it a leftover - the header read "your turn" while Claude
 * Code still worked. A leftover row never repaints; a live one's clock moves. This remembers the last
 * clock seen and when it last moved, so a ticking spinner is never judged stale.
 */
export interface SpinnerClock {
  /** the last clock seen (ms), null = none */
  elapsed: number | null;
  /** when it last moved */
  movedAt: number;
}

export const NO_SPINNER_CLOCK: SpinnerClock = { elapsed: null, movedAt: -Infinity };

/** One polled status through the clock: true while it has moved within the grace window. Pure (the
 *  session machine keeps the clock in its state). */
export function stepSpinnerClock(c: SpinnerClock, status: PtyStatus | null, now: number): { clock: SpinnerClock; ticking: boolean } {
  const elapsed = status ? statusElapsedMs(status.detail) : null;
  if (elapsed === null || elapsed <= 0) return { clock: NO_SPINNER_CLOCK, ticking: false };
  // a moving clock goes forward; a jump back is another spinner, not a tick
  const movedAt = c.elapsed !== null && elapsed > c.elapsed ? now : c.movedAt;
  return { clock: { elapsed, movedAt }, ticking: now - movedAt <= SPINNER_TICK_GRACE_MS };
}

/** The same clock with its own memory (feed every polled status). */
export function createSpinnerClock() {
  let c = NO_SPINNER_CLOCK;
  return {
    ticking(status: PtyStatus | null, now: number): boolean {
      const r = stepSpinnerClock(c, status, now);
      c = r.clock;
      return r.ticking;
    },
  };
}
