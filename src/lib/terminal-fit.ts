// s835 — how a fixed 200x50 PTY is made to FIT whatever surface it is shown on.
//
// THE DEFECT (owner, live, s835): the raw-terminal window drew the PTY at a fixed 13 px font and
// capped the OS window at `screen.availHeight - 60`. On his screen 50 rows at 13 px * 1.25 do not
// fit in that height, the host div is `overflow: hidden`, and the rows that fell off were the
// BOTTOM ones — which is exactly where Claude Code's input box lives. The one part of the terminal
// he opened it for was the part that was clipped.
//
// THE RULE (the maintainer's words, s835): "the raw terminal must not have a row limit; the bottom must ALWAYS
// be visible". So:
//   1. the FONT scales so all 50 rows fit the available height (and 200 columns the width);
//   2. below a readable floor the font stops shrinking, and the surface then anchors at the
//      BOTTOM — the top rows go out of view, never the bottom ones.
//
// The PTY itself stays 200x50 on the Rust side: the AUQ / permission parsers read the hidden M2
// terminal at that size (s256/s825), so this scales PIXELS, never the grid.

/** What a wheel decision needs to know about xterm's own scroll viewport. */
export interface ViewportScroll {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/**
 * Should the terminal KEEP a wheel event, or let the surface behind it scroll?
 *
 * The s832 defect this answers: inside a pane, xterm swallowed every wheel event, so the touchpad
 * was dead over the terminal — the grid could not be scrolled while the pointer sat on it. The rule
 * is the one browsers use for nested scrollers: keep the event only while this viewport can still
 * move in the direction asked for; at either end (or with nothing to scroll) it belongs to the page.
 */
export function shouldCaptureWheel(
  vp: ViewportScroll | null,
  deltaY: number,
  // s836 point F: claude runs on the ALTERNATE screen with mouse tracking on (measured - see
  // `lib/pty-mouse.ts`). That screen has no scrollback, so the test above always said "let the grid
  // have it" and the wheel never reached the one thing that CAN scroll: claude itself.
  appConsumesMouse = false,
): boolean {
  if (deltaY === 0) return false;
  if (appConsumesMouse) return true;
  if (!vp) return false;
  const canScroll = vp.scrollHeight > vp.clientHeight + 1;
  if (!canScroll) return false;
  if (deltaY < 0) return vp.scrollTop > 0;
  return vp.scrollTop + vp.clientHeight < vp.scrollHeight - 1;
}

/** The Rust PTY's fixed shape. Changing it breaks the TUI-menu parsers (s256/s825). */
export const PTY_COLS = 200;
export const PTY_ROWS = 50;

/** Below this the glyphs stop being readable; we anchor at the bottom instead of shrinking on. */
export const MIN_FONT_PX = 7;
/** The size the terminal used before scaling existed — still the nicest when it fits. */
export const MAX_FONT_PX = 13;
/** xterm's line box, matching the `lineHeight` passed to the Terminal. */
export const LINE_HEIGHT = 1.25;
/**
 * Monospace advance width as a fraction of the font size. Measured for JetBrains Mono / Menlo /
 * SF Mono, all ~0.6 em; a slightly generous value only ever makes the font smaller, which is the
 * safe direction (a too-large font is what clips).
 */
export const CHAR_WIDTH_RATIO = 0.6;

export interface TerminalFit {
  /** Font size to hand xterm, in CSS px. Never below `MIN_FONT_PX`. */
  fontSize: number;
  /**
   * True when even `MIN_FONT_PX` cannot fit every row in the available height. The surface then
   * anchors at the BOTTOM: the last row is painted, the top rows scroll out of view upwards.
   */
  bottomAnchored: boolean;
  /** How many of `rows` are actually painted at `fontSize`. Equals `rows` unless bottom-anchored. */
  visibleRows: number;
  /** Pixel size of the full grid at `fontSize` — what the OS window should be asked for. */
  gridWidth: number;
  gridHeight: number;
}

/**
 * Pick the font size at which `cols x rows` fits `availWidth x availHeight`.
 *
 * Both dimensions bind: the width decides how wide a 200-column line may be, the height how tall
 * 50 rows may be, and the smaller of the two wins. A non-positive or non-finite measurement (a
 * host div that has not been laid out yet, jsdom) yields the floor font and bottom anchoring —
 * "I cannot measure" must not silently produce a comfortable-looking number.
 */
export function fitTerminalFont(
  availWidth: number,
  availHeight: number,
  cols: number = PTY_COLS,
  rows: number = PTY_ROWS,
): TerminalFit {
  const usable = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);
  const w = usable(availWidth);
  const h = usable(availHeight);

  const byWidth = w / (cols * CHAR_WIDTH_RATIO);
  const byHeight = h / (rows * LINE_HEIGHT);
  const ideal = Math.floor(Math.min(byWidth, byHeight));

  const fontSize = Math.max(MIN_FONT_PX, Math.min(MAX_FONT_PX, Number.isFinite(ideal) ? ideal : MIN_FONT_PX));
  const rowPx = fontSize * LINE_HEIGHT;
  // How many rows the height can actually hold at the size we settled on.
  const fits = h > 0 ? Math.floor(h / rowPx) : 0;
  const bottomAnchored = fits < rows;

  return {
    fontSize,
    bottomAnchored,
    visibleRows: bottomAnchored ? Math.max(0, fits) : rows,
    gridWidth: Math.ceil(cols * CHAR_WIDTH_RATIO * fontSize),
    gridHeight: Math.ceil(rows * rowPx),
  };
}

/** s836 point 3 (owner decision 1a) - the PTY GRID follows the surface.
 *
 * The old model scaled the FONT so a fixed 200x50 grid fit the box; claude code kept drawing
 * 200-column frames and the surface clipped their right edge ("sprzed p", "zawier"). Now the font
 * stays readable and the number of cells is computed from the box, then pushed to the real PTY
 * (`pty_resize`), so claude redraws for the size on screen.
 *
 * Floors mirror the Rust clamp (40x10): below that claude code's own layout breaks.
 */
export const MIN_COLS = 40;
export const MIN_ROWS = 10;

/** s836 point B: hold a PROPOSED grid (xterm's own measurement) inside the same floors and ceilings
 *  the arithmetic fit and the Rust clamp use. */
export function clampGrid(cols: number, rows: number): { cols: number; rows: number } {
  return {
    cols: Math.min(400, Math.max(MIN_COLS, Math.floor(cols) || MIN_COLS)),
    rows: Math.min(200, Math.max(MIN_ROWS, Math.floor(rows) || MIN_ROWS)),
  };
}

export function fitTerminalGrid(
  widthPx: number,
  heightPx: number,
  fontPx: number = MAX_FONT_PX,
): { cols: number; rows: number } {
  const charW = fontPx * CHAR_WIDTH_RATIO;
  const lineH = fontPx * LINE_HEIGHT;
  const cols = Math.max(MIN_COLS, Math.floor((widthPx || 0) / charW) || MIN_COLS);
  const rows = Math.max(MIN_ROWS, Math.floor((heightPx || 0) / lineH) || MIN_ROWS);
  return { cols: Math.min(cols, 400), rows: Math.min(rows, 200) };
}


/**
 * s836 point S-1 - the guard that stops the fit loop.
 *
 * MEASURED (owner, `ps`): with the docked terminal tile open the WebContent process sat at
 * 100-106 % CPU across three samples; with the tile closed, 14-16 %. The loop was
 * ResizeObserver -> applyFit -> a FRESH grid object published upward -> tile state -> re-render ->
 * layout -> ResizeObserver, with nothing in it that could ever settle, because the exit condition
 * was never checked: identical numbers were republished as a new object every time.
 *
 * `true` = this proposal really differs from what is on screen and deserves the work (an xterm
 * resize, a `pty_resize`, a state update). A `null` applied = nothing has been applied yet.
 */
export function gridChanged(
  applied: { cols: number; rows: number } | null,
  next: { cols: number; rows: number },
): boolean {
  return !applied || applied.cols !== next.cols || applied.rows !== next.rows;
}

/** The observer debounce (ms) - long enough to coalesce a drag, short enough to feel instant. */
export const FIT_DEBOUNCE_MS = 50;
