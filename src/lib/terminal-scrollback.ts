// L12 point 8 (owner, s843 20:07, translated): could this window scroll the way a normal terminal
// does? - the raw/debug terminal view could not be scrolled at all.
//
// THE MEASUREMENT (code, not a guess). `RawTerminal` hands every wheel event to the application
// whenever the ALTERNATE screen is on (`shouldCaptureWheel(vp, deltaY, altScreen)`), and forwards to
// the PTY only what xterm turns into a mouse report (`isMouseReport`). Claude Code runs on the
// alternate screen; when it has NOT switched mouse tracking on, xterm produces no report — so the
// gesture was captured (the grid behind could not scroll either) and then dropped. Nothing moved,
// in either direction, which is exactly what he saw.
//
// Two rules fix it, and both live here as pure functions:
//
//   1. `wheelGoesToApp` — the wheel belongs to the application only while the application is
//      actually LISTENING for it (xterm's own `modes.mouseTrackingMode`). Otherwise it falls back
//      to the ordinary nested-scroller rule, so the surface behind can move.
//   2. `stripAltScreen` — the raw view's SCROLLBACK mode. The session backlog is replayed into a
//      normal-buffer terminal with the alternate-screen switches (and the mouse-tracking enables)
//      removed, so the history lands in xterm's own 10 000-line scrollback and the wheel scrolls it
//      like any terminal. The live view is untouched; this is a second, read-only view of the same
//      bytes.

/** xterm's `Terminal.modes.mouseTrackingMode` values. `none` = the app is not listening. */
export type MouseTrackingMode = "none" | "x10" | "vt200" | "drag" | "any";

/**
 * Does a wheel gesture belong to the application (a mouse report) rather than to a scrollbar?
 *
 * Only on the alternate screen AND only while the application asked for mouse tracking. The old
 * rule was "alternate screen" alone, which swallowed the wheel for every TUI that does not track
 * the mouse.
 */
export function wheelGoesToApp(altScreen: boolean, mode: MouseTrackingMode | undefined): boolean {
  return altScreen && !!mode && mode !== "none";
}

/**
 * The escape sequences that must not reach the SCROLLBACK terminal.
 *
 * `?1049` / `?1047` / `?47` switch the alternate screen (no scrollback by definition, which is the
 * whole problem); `?1000`-`?1003`, `?1005`, `?1006`, `?1015` switch mouse tracking on, which would
 * make the history view swallow the wheel exactly like the live one does.
 */
// eslint-disable-next-line no-control-regex -- ESC is the subject: these ARE escape sequences
const SCROLLBACK_STRIP = /\x1b\[\?(?:1049|1047|47|1000|1001|1002|1003|1005|1006|1015)[hl]/g;

/** Replay bytes, made safe for a normal-buffer terminal that must keep its scrollback. */
export function stripAltScreen(data: string): string {
  return data.replace(SCROLLBACK_STRIP, "");
}

/**
 * L15 point 4 (owner, s845 09:30, translated: "I still cannot scroll that debug terminal").
 *
 * MEASURED on the audit instance 2026-09-17 (CC 2.1.274, docked tile 71x38, session
 * f3f86c83): a wheel-up over the live raw terminal leaves the surface in `live` mode and no
 * scrollback view exists afterwards (`raw-terminal-scrollback` NOT_FOUND). The L12 mode was there
 * the whole time — behind a 60 px chip in the corner that nothing ever pointed him at.
 *
 * So the gesture itself opens it: a wheel UP, on the alternate screen, that the application is not
 * listening for, means "show me what scrolled past" — the only thing that can answer it is the
 * scrollback view.
 */
export function shouldEnterScrollback(
  altScreen: boolean,
  mode: MouseTrackingMode | undefined,
  deltaY: number,
): boolean {
  return altScreen && !wheelGoesToApp(altScreen, mode) && deltaY < 0;
}

/**
 * ...and the case L12 assumed away. MEASURED on the audit instance (raw PTY bytes, CC 2.1.274):
 * the CLI switches to the alternate screen (`ESC[?1049h`, once) AND turns mouse tracking ON
 * (`ESC[?1002h` + `ESC[?1006h`, 8 times in one session). So `wheelGoesToApp` is TRUE and the wheel
 * is forwarded — and the owner still saw nothing move, because the TUI does not scroll on it.
 *
 * The owner's rule for that case (L15 point 4, the maintainer's words through the card): a wheel-up the
 * application does not CONSUME — no mouse report left the emulator within one frame — belongs to
 * the history instead. This is the predicate for it; the component holds the two timestamps.
 */
export const WHEEL_REPORT_FRAME_MS = 48;

export function noReportWithinFrame(
  wheelAt: number,
  lastReportAt: number,
  now: number,
  frameMs = WHEEL_REPORT_FRAME_MS,
): boolean {
  return lastReportAt < wheelAt && now - wheelAt >= frameMs;
}

/**
 * ...and the way back: a wheel DOWN with the history already at its bottom is "take me back to
 * live". (A keypress does the same, in the component - there is nothing to compute for that one.)
 */
export function shouldLeaveScrollback(atBottom: boolean, deltaY: number): boolean {
  return atBottom && deltaY > 0;
}

/** Does this chunk contain anything the scrollback view has to strip? (Used by the tests + the UI
 *  hint that explains why the two views differ.) */
export function usesAltScreen(data: string): boolean {
  // eslint-disable-next-line no-control-regex -- see above: the ESC byte is what is being matched
  return /\x1b\[\?(?:1049|1047|47)h/.test(data);
}
