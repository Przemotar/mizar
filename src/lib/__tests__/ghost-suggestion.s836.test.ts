// s836 point O - Claude Code's SUGGESTION is not the operator's unsent text.
//
// What he saw at 22:02: the amber bar "Unsent text in claude's terminal input: Ok, I keep testing
// and posting more..." - a sentence he never typed. Claude Code proposes the next message inside
// its own composer; the launcher read the composer as stripped text and could not tell the two
// apart. The defence before this was a list of KNOWN placeholder phrasings, which a freely-worded
// suggestion walks straight past.
//
// MEASURED (live `claude` 2.1.270 on a pty in a scratch dir, 2026-09-14 22:2x; the raw capture is
// tests/fixtures/composer-ghost-text-2.1.270.raw):
//
//   composer with a suggestion:  ❯   ESC[2m Try "write a test for <filepath>" ESC[22m
//   composer with typed text:    ESC[19B tell me about wrapping          (no SGR at all)
//
// SGR 2 = dim. That, read from the terminal's own cells, is the discriminator.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { composerContent, extractComposerText, rowIsDimText } from "../pty-activity";

const RAW = resolve(__dirname, "../../../tests/fixtures/composer-ghost-text-2.1.270.raw");

describe("the capture this rule was measured on", () => {
  it("shows the suggestion drawn DIM right after the composer caret", () => {
    const raw = readFileSync(RAW, "utf8");
    const at = raw.indexOf("❯ ");
    expect(at).toBeGreaterThan(0);
    // caret, NBSP, then SGR 2 (dim) before the text, closed by SGR 22
    expect(raw.slice(at, at + 12)).toContain("[2m");
    const close = raw.indexOf("[22m", at);
    expect(close).toBeGreaterThan(at);
  });

  it("and typed text carrying no SGR at all", () => {
    const raw = readFileSync(RAW, "utf8");
    const at = raw.indexOf("tell me about wrapping");
    expect(at).toBeGreaterThan(0);
    expect(raw.slice(at - 6, at)).not.toContain("[2m");
  });
});

const RULE = "─".repeat(40);
const screen = (composerRow: string) => [
  "  some earlier output",
  RULE,
  composerRow,
  RULE,
  "ctx: 5% | 5h: 73% | msg 3",
];

describe("composerContent", () => {
  it("THE CASE: a dim composer row is a suggestion, not unsent text", () => {
    const lines = screen("❯ Ok, I keep testing and posting more observations");
    const dim = [false, false, true, false, false];
    const { typed, suggestion } = composerContent(lines, dim);
    expect(typed).toBe("");
    expect(suggestion).toBe("Ok, I keep testing and posting more observations");
  });

  it("the same row, NOT dim, is text he typed - the bar still fires", () => {
    const lines = screen("❯ write that out for me again");
    const dim = [false, false, false, false, false];
    const { typed, suggestion } = composerContent(lines, dim);
    expect(typed).toBe("write that out for me again");
    expect(suggestion).toBeNull();
  });

  it("an empty composer is neither", () => {
    const { typed, suggestion } = composerContent(screen("❯ "), [false, false, false, false, false]);
    expect(typed).toBe("");
    expect(suggestion).toBeNull();
  });

  it("no attribute information: the known placeholder shapes still count as a suggestion", () => {
    const { typed, suggestion } = composerContent(screen('❯ Try "fix lint errors"'));
    expect(typed).toBe("");
    expect(suggestion).toBe('Try "fix lint errors"');
  });

  it("extractComposerText keeps its old contract (typed text only)", () => {
    expect(extractComposerText(screen("❯ real text"))).toBe("real text");
    expect(extractComposerText(screen("❯ ghost"), [false, false, true, false, false])).toBe("");
    expect(extractComposerText(["nothing here"])).toBeNull();
  });
});

// s837 point 36 (owner, 12:36) — the amber bar came back, on a ghost the phrase list does not know:
// "Opened ▦ and sending - it went through right away", a sentence Claude Code proposed and he never typed.
//
// MEASURED (2026-09-15 12:5x, the SAME raw capture above replayed through an xterm parser, its
// cells read the way PtyLiveStatus reads them):
//
//   ❯·nor  T·DIM r·DIM y·DIM "·DIM w·DIM …
//
// The caret is drawn before the SGR 2 that opens the suggestion, so it is NOT dim — and the rule in
// the component asked for EVERY inked cell on the row to be dim. It could therefore never be true
// on a real screen: the dim discriminator never once fired, and what suppressed the bar in s836 was
// only `isInputPlaceholder`'s list of known phrasings. A freely-worded ghost walks past a list.
describe("rowIsDimText (s837 point 36)", () => {
  const cells = (caret: string, text: string, dim: boolean) => [
    { chars: caret, dim: false },
    { chars: " ", dim: false },
    ...[...text].map((c) => ({ chars: c, dim })),
  ];

  it("THE CASE: a normal caret in front of dim text is still a ghost", () => {
    expect(rowIsDimText(cells("❯", 'Try "write a test for <filepath>"', true))).toBe(true);
  });

  it("the owner's multibyte ghost classifies the same way", () => {
    expect(rowIsDimText(cells("❯", "Opened ▦ and sending - it went through right away", true))).toBe(true);
  });

  it("text he typed (no SGR at all) is still his", () => {
    expect(rowIsDimText(cells("❯", "write that out for me again", false))).toBe(false);
  });

  // s839 point 13 replaced the all-or-nothing rule this test used to pin ("one normal character
  // makes the row his"). A repaint leaves stale cells on a row it has just drawn — measured on a
  // live 2.1.272 screen at the owner's own 61x17 grid — so one such cell handed Claude Code's
  // ghost to the amber bar. The rule is now a majority; the two directions are pinned here.
  it("a MINORITY of stale characters no longer hands the ghost to the amber bar", () => {
    const row = cells("❯", "ghost", true);
    row[row.length - 1] = { chars: "t", dim: false };
    expect(rowIsDimText(row)).toBe(true);
  });

  it("but a row that is mostly NOT dim is still his", () => {
    const row = cells("❯", "ghost", false);
    row[2] = { chars: "g", dim: true };
    expect(rowIsDimText(row)).toBe(false);
  });

  it("a bare caret is chrome, not dim text", () => {
    expect(rowIsDimText(cells("❯", "", true))).toBe(false);
    expect(rowIsDimText([])).toBe(false);
  });

  it("the box borders a redraw leaves on the row are chrome too", () => {
    expect(
      rowIsDimText([
        { chars: "│", dim: false },
        ...cells("❯", "a suggestion", true),
        { chars: "│", dim: false },
      ]),
    ).toBe(true);
  });
});

describe("the owner's ghost, end to end (s837 point 36)", () => {
  const GHOST = "Opened ▦ and sending - it went through right away";
  const dimRowsFor = (lines: string[], ghostRow: string | null) =>
    lines.map((l) =>
      rowIsDimText(
        [...l].map((c) => ({ chars: c, dim: ghostRow !== null && l === ghostRow && c !== "❯" })),
      ),
    );

  it("is a suggestion, and never 'unsent text'", () => {
    const row = `❯ ${GHOST}`;
    const lines = screen(row);
    const { typed, suggestion } = composerContent(lines, dimRowsFor(lines, row));
    expect(typed).toBe("");
    expect(suggestion).toBe(GHOST);
  });

  it("the same sentence TYPED by him keeps the bar", () => {
    const row = `❯ ${GHOST}`;
    const lines = screen(row);
    const { typed, suggestion } = composerContent(lines, dimRowsFor(lines, null));
    expect(typed).toBe(GHOST);
    expect(suggestion).toBeNull();
  });
});

// The same rule, measured on the CAPTURE ITSELF rather than on hand-built cells: the raw bytes go
// through a real terminal parser, and the cells come out of its buffer exactly as PtyLiveStatus
// reads them. This is the test the s836 fix did not have — its dim rows were written by hand, so
// they described a screen that never existed (the caret came out dim there, and never does live).
describe("the real capture, replayed through a terminal parser", () => {
  const ghostScreen = () => {
    const raw = readFileSync(RAW, "utf8");
    // Everything up to the moment he starts typing: the screen is then holding the ghost.
    return raw.slice(0, raw.indexOf("tell me about wrapping") - 40);
  };

  const parse = async (raw: string) => {
    const { default: pkg } = await import("@xterm/headless");
    const term = new pkg.Terminal({ cols: 100, rows: 24, allowProposedApi: true });
    await new Promise<void>((resolve) => term.write(raw, resolve));
    const buf = term.buffer.active;
    const rows: { text: string; dim: boolean }[] = [];
    for (let r = buf.baseY; r < buf.baseY + term.rows; r++) {
      const line = buf.getLine(r);
      const cells = [];
      for (let x = 0; x < (line?.length ?? 0); x++) {
        const cell = line!.getCell(x);
        const chars = cell?.getChars() ?? "";
        if (!chars || !chars.trim()) continue;
        // s839: `isDim()` returns the attribute BIT, not a boolean, so `=== true` was false on
        // every dim cell and this "replayed through a real terminal parser" test was reading a
        // screen with no dim on it at all. `PtyLiveStatus` uses `Boolean(...)`; so does this now.
        cells.push({ chars, dim: Boolean(cell?.isDim()) });
      }
      rows.push({ text: line?.translateToString(true) ?? "", dim: rowIsDimText(cells) });
    }
    return rows;
  };

  it("classifies Claude Code's ghost as a suggestion, not as unsent text", async () => {
    const rows = await parse(ghostScreen());
    const { typed, suggestion } = composerContent(
      rows.map((r) => r.text),
      rows.map((r) => r.dim),
    );
    expect(suggestion).toBe('Try "write a test for <filepath>"');
    expect(typed).toBe("");
  });

  it("and the text he then TYPES on the same screen is his", async () => {
    const rows = await parse(readFileSync(RAW, "utf8"));
    const { typed, suggestion } = composerContent(
      rows.map((r) => r.text),
      rows.map((r) => r.dim),
    );
    expect(typed).toBe("tell me about wrapping");
    expect(suggestion).toBeNull();
  });
});
