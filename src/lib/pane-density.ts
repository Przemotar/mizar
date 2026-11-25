// T1831 (owner s849 09:36: with four panes "the session itself has very little vertical room") —
// when a pane counts as SHORT, and its composer goes to one tight line with no hint.

/** Below this pane height (px) the composer is compact. Four panes on a 1000 px window are
 *  ~470 px each; two stacked are ~940. */
export const SHORT_PANE_PX = 640;

/** 0 = not measured yet (never short). */
export function isShortPane(heightPx: number): boolean {
  return heightPx > 0 && heightPx < SHORT_PANE_PX;
}
