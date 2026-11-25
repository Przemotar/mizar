// B408: the poller's dim / grey sweep counts in place (`sweepRowAttrs`) instead of building a cell
// array per row for `rowIsDimText` / `rowIsMutedText`. Its verdicts must be theirs, row for row.

import { describe, it, expect } from "vitest";
import { sweepRowAttrs, rowIsDimText, rowIsMutedText, type RowCell, type SweepCell, type SweepLine } from "../pty-activity";

interface FixtureCell {
  chars: string;
  dim?: boolean;
  /** foreground as RGB, or undefined for a palette colour */
  rgb?: number;
  /** the second cell of a wide glyph (xterm reads it as nothing) */
  half?: boolean;
}

const GREY = 0x808080;
const BLUE = 0x3366ff;

function lineOf(cells: FixtureCell[], cols = 200): { line: SweepLine; text: string } {
  const at = (x: number): SweepCell => {
    const c = cells[x] ?? { chars: "" };
    return {
      getChars: () => c.chars,
      isDim: () => (c.dim ? 1 : 0),
      isFgRGB: () => c.rgb !== undefined,
      getFgColor: () => c.rgb ?? 0,
    };
  };
  // translateToString(true): a blank cell reads as a space, a wide glyph's second cell as nothing
  const text = cells
    .map((c) => (c.half ? "" : c.chars === "" ? " " : c.chars))
    .join("")
    .replace(/\s+$/u, "");
  return { line: { length: cols, getCell: (x) => at(x) }, text };
}

/** What the poller built before: the non-blank cells, then the two verdict functions. */
function oldVerdicts(cells: FixtureCell[]): [boolean, boolean] {
  const row: RowCell[] = cells
    .filter((c) => c.chars && c.chars.trim())
    .map((c) => ({ chars: c.chars, dim: Boolean(c.dim), muted: c.rgb === GREY }));
  return [rowIsDimText(row), rowIsMutedText(row)];
}

function newVerdicts(cells: FixtureCell[]): [boolean, boolean] {
  const { line, text } = lineOf(cells);
  const dim: boolean[] = [];
  const muted: boolean[] = [];
  const buf = lineOf([]).line.getCell(0)!;
  sweepRowAttrs(line, text, buf, dim, muted, 0);
  return [dim[0]!, muted[0]!];
}

const word = (s: string, extra: Partial<FixtureCell> = {}): FixtureCell[] => Array.from(s).map((chars) => ({ chars, ...extra }));

const FIXTURES: Record<string, FixtureCell[]> = {
  empty: [],
  "typed text": [...word("❯ "), ...word("hello alpha")],
  "the composer ghost (caret before the SGR 2)": [...word("❯ "), ...word('Try "write a test"', { dim: true })],
  "a ghost with a smear (27 of 40 dim)": [...word("x".repeat(13)), ...word("y".repeat(27), { dim: true })],
  "just under the ratio": [...word("a".repeat(5)), ...word("b".repeat(7), { dim: true })],
  "a grey description": [...word("│ "), ...word("Run the alpha tests", { rgb: GREY })],
  "a blue row is not grey": word("Run the beta tests", { rgb: BLUE }),
  "half dim, half grey": [...word("abcd", { dim: true }), ...word("efgh", { rgb: GREY })],
  "chrome only": word("│ ┃ ┆ ┊ ❯ >"),
  "wide glyphs (two cells each)": [
    { chars: "中" },
    { chars: "", half: true },
    { chars: "文", dim: true },
    { chars: "", half: true },
    ...word("ab", { dim: true }),
  ],
  "a row of wide glyphs only (the column bound)": Array.from("中文字").flatMap((chars) => [{ chars, dim: true }, { chars: "", half: true }]),
  "blank cells inside the row": [...word("ab", { dim: true }), { chars: "" }, { chars: " " }, ...word("cd", { dim: true })],
};

describe("B408 sweepRowAttrs gives rowIsDimText / rowIsMutedText's verdicts", () => {
  for (const [name, cells] of Object.entries(FIXTURES)) {
    it(name, () => {
      expect(newVerdicts(cells)).toEqual(oldVerdicts(cells));
    });
  }

  it("generated rows (a fixed seed) agree too", () => {
    let seed = 408;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const glyphs = ["a", "Z", "7", "❯", "│", " ", "", "中", "…", ">"];
    for (let n = 0; n < 500; n++) {
      const cells: FixtureCell[] = [];
      const len = Math.floor(rnd() * 60);
      for (let x = 0; x < len; x++) {
        const chars = glyphs[Math.floor(rnd() * glyphs.length)]!;
        const r = rnd();
        cells.push({ chars, dim: rnd() < 0.5, rgb: r < 0.33 ? GREY : r < 0.5 ? BLUE : undefined });
        if (chars === "中") cells.push({ chars: "", half: true });
      }
      expect(newVerdicts(cells), JSON.stringify(cells)).toEqual(oldVerdicts(cells));
    }
  });
});
