// @vitest-environment jsdom
//
// s836 point B — the docked terminal tile cut its own bottom off.
//
// The owner's screenshot: tile "Terminal · <id> · 76x46 · webgl", last rows (prompt + statusline)
// outside the visible area, the bottom line sliced through the middle of its glyphs.
//
// The arithmetic: `fitTerminalGrid` derived rows from `fontSize * LINE_HEIGHT` = 13 * 1.25 = 16.25
// px. xterm rounds its cell box UP to whole pixels (17 px), so a 760 px tile was told it holds
// floor(760 / 16.25) = 46 rows while xterm can only paint floor(760 / 17) = 44 - and the host is
// `overflow: hidden`, so the two rows that fell off were the LAST two. The fix asks xterm itself
// (FitAddon.proposeDimensions), which measures the real cell; the arithmetic stays as the fallback
// for jsdom / pre-layout.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fitTerminalGrid, clampGrid, LINE_HEIGHT, MAX_FONT_PX, MIN_COLS, MIN_ROWS } from "@/lib/terminal-fit";

const SRC = join(__dirname, "..", "..");
const read = (rel: string) => readFileSync(join(SRC, rel), "utf8");

describe("the tile grid is measured, not assumed", () => {
  it("THE DEFECT: the arithmetic fit over-counts rows against xterm's rounded cell", () => {
    const tileHeight = 760;
    const arithmetic = fitTerminalGrid(1000, tileHeight, MAX_FONT_PX).rows;
    const xtermCellPx = Math.ceil(MAX_FONT_PX * LINE_HEIGHT); // what xterm actually paints
    const reallyFits = Math.floor(tileHeight / xtermCellPx);
    expect(arithmetic).toBeGreaterThan(reallyFits); // 46 > 44 — the two clipped rows
  });

  it("a measured proposal is taken as-is inside the floors and the Rust clamp", () => {
    expect(clampGrid(76, 44)).toEqual({ cols: 76, rows: 44 });
    expect(clampGrid(2, 1)).toEqual({ cols: MIN_COLS, rows: MIN_ROWS });
    expect(clampGrid(9999, 9999)).toEqual({ cols: 400, rows: 200 });
    expect(clampGrid(80.9, 24.9)).toEqual({ cols: 80, rows: 24 });
  });

  it("RawTerminal prefers xterm's own measurement and falls back to the arithmetic fit", () => {
    const src = read("components/terminal/RawTerminal.tsx");
    expect(src).toContain("fit?.proposeDimensions()");
    expect(src).toContain("fitTerminalGrid(rect.width, rect.height, MAX_FONT_PX)");
  });

  it("every resize and the history replay end at the bottom of the buffer", () => {
    const src = read("components/terminal/RawTerminal.tsx");
    // one inside applyFit, one after the backlog replay - and, since L12 point 8, one more after
    // the SCROLLBACK view's replay, which opens at the newest bytes for the same reason.
    expect(src.match(/t\.scrollToBottom\(\)/g) ?? []).toHaveLength(3);
  });
});
