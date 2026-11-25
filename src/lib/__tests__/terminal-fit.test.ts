// s835 — the raw terminal's fit rule, pinned.
//
// The defect: a fixed 13 px font for a 200x50 PTY inside a surface capped at screen height - 60 px
// clipped the BOTTOM rows (Claude Code's input box) under `overflow: hidden`. The owner's rule:
// "no row limit; the bottom must ALWAYS be visible".

import { describe, it, expect } from "vitest";
import {
  shouldCaptureWheel,
  fitTerminalFont,
  MIN_FONT_PX,
  MAX_FONT_PX,
  LINE_HEIGHT,
  CHAR_WIDTH_RATIO,
  PTY_COLS,
  PTY_ROWS,
} from "../terminal-fit";

/** The height 50 rows need at a given font — the number the old code never asked for. */
const heightFor = (font: number) => PTY_ROWS * font * LINE_HEIGHT;
const widthFor = (font: number) => PTY_COLS * font * CHAR_WIDTH_RATIO;

describe("fitTerminalFont", () => {
  it("a surface big enough for the comfortable font gets it, and every row fits", () => {
    const fit = fitTerminalFont(widthFor(MAX_FONT_PX) + 200, heightFor(MAX_FONT_PX) + 200);
    expect(fit.fontSize).toBe(MAX_FONT_PX);
    expect(fit.bottomAnchored).toBe(false);
    expect(fit.visibleRows).toBe(PTY_ROWS);
  });

  it("THE DEFECT: the height the owner actually had no longer clips — the font shrinks instead", () => {
    // A 2880x1800 retina screen at 2x is 1440x900 logical; the old cap was availHeight - 60 = 840.
    // 50 rows at 13 px * 1.25 need 812.5 px of TERMINAL, and the header + padding ate the rest, so
    // the last rows fell outside a container with overflow: hidden.
    const fit = fitTerminalFont(1400, 780);
    expect(fit.fontSize).toBeLessThan(MAX_FONT_PX);
    expect(fit.bottomAnchored).toBe(false);
    expect(fit.visibleRows).toBe(PTY_ROWS);
    // and the grid it asks for really does fit the surface it was measured against
    expect(fit.gridHeight).toBeLessThanOrEqual(780);
    expect(fit.gridWidth).toBeLessThanOrEqual(1400);
  });

  it("the narrow dimension binds: a wide, short surface is limited by height", () => {
    const fit = fitTerminalFont(5000, heightFor(9));
    expect(fit.fontSize).toBe(9);
  });

  it("the narrow dimension binds the other way: a tall, narrow surface is limited by width", () => {
    const fit = fitTerminalFont(widthFor(8), 5000);
    expect(fit.fontSize).toBe(8);
  });

  it("never goes below the readable floor", () => {
    const fit = fitTerminalFont(200, 120);
    expect(fit.fontSize).toBe(MIN_FONT_PX);
  });

  // The owner's amendment, s835: when even the floor cannot fit 50 rows, the BOTTOM row is the one
  // that survives. Clipping the top is a scrollback; clipping the bottom is losing the input box.
  it("BOTTOM ANCHOR: a surface too short even at the floor font anchors at the bottom", () => {
    const tooShort = heightFor(MIN_FONT_PX) / 2;
    const fit = fitTerminalFont(1400, tooShort);
    expect(fit.fontSize).toBe(MIN_FONT_PX);
    expect(fit.bottomAnchored).toBe(true);
    expect(fit.visibleRows).toBeLessThan(PTY_ROWS);
    expect(fit.visibleRows).toBeGreaterThan(0);
  });

  it("a surface one row short is still bottom-anchored, not silently 'fine'", () => {
    const fit = fitTerminalFont(1400, heightFor(MIN_FONT_PX) - MIN_FONT_PX * LINE_HEIGHT);
    expect(fit.bottomAnchored).toBe(true);
    expect(fit.visibleRows).toBe(PTY_ROWS - 1);
  });

  it("an unmeasurable surface says so (floor font, anchored) instead of inventing a comfortable one", () => {
    for (const [w, h] of [
      [0, 0],
      [-10, 500],
      [Number.NaN, 500],
      [1400, Number.POSITIVE_INFINITY],
    ] as const) {
      const fit = fitTerminalFont(w, h);
      expect(fit.fontSize).toBeGreaterThanOrEqual(MIN_FONT_PX);
      expect(fit.fontSize).toBeLessThanOrEqual(MAX_FONT_PX);
    }
    expect(fitTerminalFont(0, 0).bottomAnchored).toBe(true);
  });
});

// s832 defect, kept fixed in the pane shape (s835): xterm ate every wheel event, so the touchpad
// was dead over the terminal and the grid behind it could not be scrolled.
describe("shouldCaptureWheel", () => {
  const scrollable = { scrollTop: 100, scrollHeight: 1000, clientHeight: 400 };

  it("keeps the event while the terminal can still scroll that way", () => {
    expect(shouldCaptureWheel(scrollable, -10)).toBe(true);
    expect(shouldCaptureWheel(scrollable, 10)).toBe(true);
  });

  it("lets the page have it at the top and at the bottom", () => {
    expect(shouldCaptureWheel({ ...scrollable, scrollTop: 0 }, -10)).toBe(false);
    expect(shouldCaptureWheel({ ...scrollable, scrollTop: 600 }, 10)).toBe(false);
  });

  it("a terminal with nothing to scroll never steals the wheel", () => {
    expect(shouldCaptureWheel({ scrollTop: 0, scrollHeight: 400, clientHeight: 400 }, 10)).toBe(false);
    expect(shouldCaptureWheel(null, 10)).toBe(false);
    expect(shouldCaptureWheel(scrollable, 0)).toBe(false);
  });
});
