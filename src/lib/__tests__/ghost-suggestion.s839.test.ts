// s839 point 13 (owner, 15:49) -- "That text in the terminal typed itself, it was not me."
//
// The composer bar announced `Unsent text in claude's terminal input: A, instaluj tmux` — Claude
// Code's own predicted reply, which the orchestrator then read as his answer to a decision card.
// s837 point 36 had already taught `rowIsDimText` about the non-dim caret; it did not hold live.
//
// MEASURED (this file's fixture): a live interactive `claude` 2.1.272 on a pty sized to the owner's
// own pane, 61x17, 2026-09-15 16:1x, raw byte log replayed through @xterm/headless exactly as
// `PtyLiveStatus` reads it. Two facts came out of that one screen:
//
//   row 13  ❯ Try "how does <filepath> work?"            <- 27 inked cells, ALL dim (SGR 2)
//   row 11  ───────────────────      ● high · /effort    <- a fresh box rule carrying 13 inked
//                                                           cells of the PREVIOUS frame's popover
//
// So the ghost is still drawn dim at 2.1.272 (the first test below pins that at his grid), and a
// repaint does leave foreign, NON-dim cells on a row it has just redrawn (the second). The rule
// that shipped was all-or-nothing, so one such cell on the ghost row hands the ghost to the amber
// bar. The two tests after that are the ones that were red before this change.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { composerContent, rowIsDimText, DIM_ROW_RATIO, type RowCell } from "../pty-activity";

const RAW = resolve(__dirname, "../../../tests/fixtures/composer-ghost-2.1.272-61x17.raw");
const COLS = 61;
const ROWS = 17;

/** Replay the capture the way PtyLiveStatus does: one hidden terminal at the PTY's own grid, then
 *  the visible screen's rows and their per-row dim verdict. */
async function replay(upto?: number) {
  const raw = readFileSync(RAW);
  const { default: pkg } = await import("@xterm/headless");
  const term = new pkg.Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true, scrollback: 0 });
  await new Promise<void>((res) => term.write(raw.subarray(0, upto ?? raw.length), res));
  const buf = term.buffer.active;
  const lines: string[] = [];
  const dimRows: boolean[] = [];
  const cellsByRow: RowCell[][] = [];
  for (let r = buf.baseY; r < buf.baseY + term.rows; r++) {
    const line = buf.getLine(r);
    lines.push(line?.translateToString(true) ?? "");
    const cells: RowCell[] = [];
    for (let x = 0; x < (line?.length ?? 0); x++) {
      const cell = line!.getCell(x);
      const chars = cell?.getChars() ?? "";
      if (!chars || !chars.trim()) continue;
      // `isDim()` returns the ATTRIBUTE BIT (134217728), not a boolean — `Boolean(...)`, exactly as
      // `PtyLiveStatus` reads it. The s836/s837 ghost tests compared it with `=== true`, so every
      // dim row they replayed came out `false` and both of their "real capture" assertions passed
      // through `isInputPlaceholder` instead. That is why two shipped fixes for this bug had a
      // green test and still failed on his screen: the instrument could not see dim at all.
      cells.push({ chars, dim: Boolean(cell?.isDim()) });
    }
    cellsByRow.push(cells);
    dimRows.push(rowIsDimText(cells));
  }
  return { lines, dimRows, cellsByRow };
}

// The frame where the composer holds the ghost, before the first prompt is sent.
const GHOST_FRAME_BYTES = 1200;
const GHOST = 'Try "how does <filepath> work?"';

describe("the owner's grid, live (claude 2.1.272, 61x17)", () => {
  it("still draws its composer ghost DIM, and the bar stays empty", async () => {
    const { lines, dimRows } = await replay(GHOST_FRAME_BYTES);
    const { typed, suggestion } = composerContent(lines, dimRows);
    expect(suggestion).toBe(GHOST);
    expect(typed, "the amber 'unsent text' bar must stay empty").toBe("");
  });

  it("and the same repaint leaves foreign, NON-dim cells right beside the composer box", async () => {
    const { lines, cellsByRow } = await replay(GHOST_FRAME_BYTES);
    const smear = smearRow(lines);
    expect(smear, "the measured smear is gone — re-measure before trusting the rule").toBeGreaterThan(0);
    // The previous frame's `/effort` popover, still inked while the box below it is redrawn.
    expect(cellsByRow[smear]!.length).toBe(13);
    expect(cellsByRow[smear]!.every((c) => !c.dim)).toBe(true);
  });
});

/** The row carrying the PREVIOUS frame's popover, one row above the composer box being redrawn. */
const smearRow = (lines: string[]) =>
  lines.findIndex((l, i) => l.includes("/effort") && /^─{10,}\s*$/.test(lines[i + 1] ?? ""));

describe("THE CASE: the measured smear landing on the measured ghost", () => {
  it("is still Claude Code's ghost, not his unsent text", async () => {
    const { cellsByRow, lines } = await replay(GHOST_FRAME_BYTES);
    const ghostRow = lines.findIndex((l) => l.includes(GHOST));
    // The two rows as the terminal really drew them, overlaid: exactly what one frame of a
    // half-painted composer hands the poller. All-or-nothing called this his text; the ratio
    // rule does not.
    const smeared = [...cellsByRow[ghostRow]!, ...cellsByRow[smearRow(lines)]!];
    expect(rowIsDimText(smeared)).toBe(true);
  });

  it("while text he typed carries no dim at all and stays his", () => {
    const his: RowCell[] = [...'❯ A, instaluj tmux'].map((c) => ({ chars: c, dim: false }));
    expect(rowIsDimText(his)).toBe(false);
  });

  it("and the threshold is the one the smear was measured against", () => {
    expect(DIM_ROW_RATIO).toBeLessThanOrEqual(27 / (27 + 13));
  });
});

describe("a ghost that WRAPS on his 61-column pane", () => {
  // `findComposerBlock` joins the prompt row with its wrapped continuation rows, but the dim
  // verdict used to be read from the FIRST row only. A ghost whose first row is smeared past the
  // threshold therefore reached the bar with its whole wrapped text.
  const RULE = "─".repeat(40);
  const lines = [
    "  earlier output",
    RULE,
    "❯ A, instaluj tmux - and here is the rest of the suggestion",
    "  that Claude Code wrapped onto a second row",
    RULE,
    "ctx: 4% | 5h: 48%",
  ];

  it("is a suggestion when ANY row of the composer block is dim", () => {
    const { typed, suggestion } = composerContent(lines, [false, false, false, true, false, false]);
    expect(typed).toBe("");
    expect(suggestion).toContain("A, instaluj tmux");
  });

  it("and is still his when no row of the block is dim", () => {
    const { typed, suggestion } = composerContent(lines, [false, false, false, false, false, false]);
    expect(typed).toContain("A, instaluj tmux");
    expect(suggestion).toBeNull();
  });
});
