// s836 point F — why the raw terminal could not be scrolled at all, measured rather than guessed.
//
// Live capture of `claude` 2.1.270 under a PTY (2026-09-14 20:26, scratchpad `resume.bin`), the
// mode-setting bytes it writes at startup:
//
//   ESC[?1049h   switch to the ALTERNATE screen
//   ESC[?1000h ESC[?1002h ESC[?1003h ESC[?1006h   mouse tracking, SGR encoding
//
// Two consequences, and together they are the whole defect:
//
//   1. the alternate screen HAS no scrollback - xterm cannot scroll it, by design and like every
//      other terminal emulator. Scrolling claude's history is claude's own job, driven by the
//      mouse reports it just asked for;
//   2. `RawTerminal` forwards `onKey` only (deliberately: `onData` also carries the DA/DSR
//      capability replies, which the hidden parser terminal already answers). Mouse reports travel
//      on `onData`, so they were dropped - the wheel reached nothing at all.
//
// So the terminal forwards mouse reports and NOTHING else from `onData`. The predicate below is
// that filter, kept pure so the rule is assertable without a PTY.

/**
 * Is `data` a mouse report that the application asked for?
 *
 * Two encodings exist in the wild and claude enables both paths:
 *   * SGR (DECSET 1006): `ESC [ < b ; x ; y M|m` — what 2.1.270 actually receives;
 *   * legacy X10 (DECSET 1000): `ESC [ M` followed by three bytes.
 *
 * Everything else on `onData` — capability replies, pasted text, keystrokes — is someone else's
 * job, so the predicate is written tight: no prefix match, no "starts with ESC[".
 */
export function isMouseReport(data: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (/^\x1b\[<\d+;\d+;\d+[Mm]$/.test(data)) return true;
  return data.length === 6 && data.startsWith("\x1b[M");
}
