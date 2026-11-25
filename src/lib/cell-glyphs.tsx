// B250 B15 (QA run C39): `/context` draws its grid and legend with glyphs a terminal gives ONE cell
// (⛀ ⛁ ⛶ ⛝ ...). The browser's monospace font has none of them, the fallback font draws them wider,
// and the legend rows that start with such a glyph sat visibly out of column ("Compact buffer",
// "Free space"). Each such glyph is boxed to exactly one cell (1ch), the way the terminal lays it out.

import type { ReactNode } from "react";

/** The Misc Symbols Claude Code's context grid uses, plus the dingbat-range squares it may print. */
const CELL_GLYPH_RE = /([⛀-⛃⛶⛝■-□▪-▫◼-◾])/u;

/** True when the text holds one of the glyphs that needs boxing. */
export function hasCellGlyphs(text: string): boolean {
  return CELL_GLYPH_RE.test(text);
}

/** The text with each one-cell glyph in its own 1ch box; plain text stays text. */
export function withCellGlyphs(text: string): ReactNode[] {
  return text.split(CELL_GLYPH_RE).map((part, i) =>
    i % 2 === 1 ? (
      <span key={i} className="lc-cell-glyph" aria-hidden={false}>
        {part}
      </span>
    ) : (
      part
    ),
  );
}
