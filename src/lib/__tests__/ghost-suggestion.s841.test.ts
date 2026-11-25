// s841 point 1 (owner obs 17, his THIRD report) - "the popup 'Unsent text in claude's terminal
// input' is still there; either remove it, or the suggested input is copied into Claude Code as a
// GHOST in the input box and Tab types it in".
//
// TWO MEASUREMENTS, both live, both on 2026-09-15 with claude 2.1.272 on Haiku at his own 61x17
// grid. The CLI's predicted next prompt (setting `promptSuggestionEnabled`; forced on for the
// subject session with CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=true) appears ~13 s after a turn ends.
//
//   1. OFFLINE, the bytes of a real session replayed through the same emulator the pane uses: the
//      ghost row is dim in BOTH host modes and `composerContent` already calls it a suggestion.
//      Fixtures + verbatim dumps:
//        tests/fixtures/pty-screens/composer-ghost-2.1.272-61x17-haiku-s841-direct.raw|.dump.txt
//        tests/fixtures/pty-screens/composer-ghost-2.1.272-61x17-haiku-s841-tmux.raw|.dump.txt
//   2. LIVE in the launcher, same CLI, same feature: the amber bar fired anyway, carrying the
//      CLI's own predicted prompt ("no tmux needed", audit instance 21:52). The attribute did not
//      survive into the pane's buffer.
//
// So the screen cannot decide who wrote it, and `attributeComposer` adds the question the screen
// cannot answer: did the launcher WITNESS the operator type this? Only then may the amber bar - a
// claim about him - carry it.
//
// The third fixture is the other direction: text typed into the CLI from outside the launcher,
// NOT dim. The screen calls it typed (correct), and with no witness record it is still offered as
// a ghost rather than announced as his - the text reaches him either way.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { composerContent, attributeComposer, rowIsDimText, type RowCell } from "../pty-activity";

const DIR = resolve(__dirname, "../../../tests/fixtures/pty-screens");
const COLS = 61;
const ROWS = 17;

/** Replay a real capture the way PtyLiveStatus reads a live session: one hidden terminal at the
 *  PTY's own grid, then the visible rows and their per-row dim verdict. */
async function replay(file: string) {
  const raw = readFileSync(resolve(DIR, file));
  const { default: pkg } = await import("@xterm/headless");
  const term = new pkg.Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true, scrollback: 0 });
  await new Promise<void>((res) => term.write(raw, res));
  const buf = term.buffer.active;
  const lines: string[] = [];
  const dimRows: boolean[] = [];
  for (let r = buf.baseY; r < buf.baseY + term.rows; r++) {
    const line = buf.getLine(r);
    lines.push(line?.translateToString(true) ?? "");
    const cells: RowCell[] = [];
    for (let x = 0; x < (line?.length ?? 0); x++) {
      const cell = line!.getCell(x);
      const chars = cell?.getChars() ?? "";
      if (!chars || !chars.trim()) continue;
      cells.push({ chars, dim: Boolean(cell?.isDim()) });
    }
    dimRows.push(rowIsDimText(cells));
  }
  return { lines, dimRows };
}

describe("the CLI's predicted next prompt, on real screens (2.1.272, 61x17, Haiku)", () => {
  it("direct PTY host: the ghost is dim and reads as a suggestion, never as typed text", async () => {
    const { lines, dimRows } = await replay("composer-ghost-2.1.272-61x17-haiku-s841-direct.raw");
    expect(composerContent(lines, dimRows)).toEqual({ typed: "", suggestion: "yes" });
  });

  it("tmux host (pty_host: tmux, tmux 3.7c): the same screen through a tmux client, same verdict", async () => {
    const { lines, dimRows } = await replay("composer-ghost-2.1.272-61x17-haiku-s841-tmux.raw");
    expect(composerContent(lines, dimRows)).toEqual({ typed: "", suggestion: "yes" });
  });

  it("text typed into the CLI from outside the launcher is NOT dim - the screen calls it typed", async () => {
    const { lines, dimRows } = await replay("composer-typed-outside-2.1.272-61x17-haiku-s841.raw");
    expect(composerContent(lines, dimRows)).toEqual({
      typed: "text typed outside the launcher",
      suggestion: null,
    });
  });
});

describe("attributeComposer - only what the launcher witnessed wears the amber bar", () => {
  const read = { typed: "no tmux needed", suggestion: null };

  it("THE LIVE CASE: the dim attribute was lost, so the screen says 'typed' - no witness, no bar", () => {
    expect(attributeComposer(read, null)).toEqual({ typed: "", suggestion: "no tmux needed" });
  });

  it("witnessed him type something else: still not his", () => {
    expect(attributeComposer(read, false)).toEqual({ typed: "", suggestion: "no tmux needed" });
  });

  it("witnessed him type exactly this: the bar is right and keeps it", () => {
    expect(attributeComposer(read, true)).toEqual(read);
  });

  it("a suggestion the screen already identified stays a suggestion", () => {
    const ghost = { typed: "", suggestion: "yes" };
    expect(attributeComposer(ghost, null)).toEqual(ghost);
    expect(attributeComposer(ghost, true)).toEqual(ghost);
  });

  it("an empty or absent composer is not an attribution question", () => {
    expect(attributeComposer({ typed: null, suggestion: null }, null)).toEqual({
      typed: null,
      suggestion: null,
    });
    expect(attributeComposer({ typed: "   ", suggestion: null }, null)).toEqual({
      typed: "   ",
      suggestion: null,
    });
  });
});
