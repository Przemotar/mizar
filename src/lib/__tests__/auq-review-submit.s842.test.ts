// s842 batch 10 — the last step of a multi-question AskUserQuestion, on the REAL bytes.
//
// Everything this project knew about the review screen came from screens typed out by hand from a
// dump. `src/lib/tui-fixtures/auq-review-screen.bytes` is the other thing: the verbatim byte stream
// Claude Code 2.1.273 wrote to the PTY on 2026-09-16 while a two-question AskUserQuestion sat at
// "Ready to submit your answers?" (audit instance, a throwaway project with mock content — the
// project path in it is a placeholder, build.md 22). It is one self-contained frame: it opens with
// the `ESC[?1049h ESC[2J ESC[H` the CLI sent, so replaying it is the whole screen, not a fragment.
//
// Two things ride on it.
//
// 1. The card must be able to press Submit. Batch 8 got both answers into the CLI and then had to
//    use a terminal for the last press, which is the defect the owner reported: the launcher card
//    has to carry the flow END TO END.
// 2. The GRID must be the CLI's own. The bytes are full of absolute addressing (`ESC[12G`,
//    `ESC[42B`) and of cursor-forward moves used INSTEAD of spaces (`ESC[7C`), so a buffer at the
//    wrong width parses text from cells the CLI never wrote to — and a buffer that MISSED earlier
//    frames keeps stale characters showing through the gaps forever, because a cursor-forward move
//    erases nothing. That second property is why the parser buffer must replay the session backlog
//    (`PtyLiveStatus`), and the third test below is its mechanism, measured rather than asserted.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseAuqMenu } from "../pty-auq";

const FIXTURE = resolve(__dirname, "../tui-fixtures/auq-review-screen.bytes");
const COLS = 200;
const ROWS = 50;

async function screenOf(bytes: string, cols = COLS, rows = ROWS): Promise<string[]> {
  const { default: pkg } = await import("@xterm/headless");
  const term = new pkg.Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 });
  await new Promise<void>((res) => term.write(bytes, res));
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let r = buf.baseY; r < buf.baseY + term.rows; r++) {
    lines.push(buf.getLine(r)?.translateToString(true) ?? "");
  }
  return lines;
}

const raw = readFileSync(FIXTURE, "utf8");

describe("the review screen of a two-question AskUserQuestion (CC 2.1.273, real bytes)", () => {
  it("carries no owner path — it can ship (identity tokens are the identity-check gate's job)", () => {
    expect(raw).not.toMatch(/\/Users\/[a-z]/);
    expect(raw).not.toContain("Application Support");
  });

  it("draws for a 200-column grid", async () => {
    // The CLI's own rules are the measurement: it fills the width, so the longest run of `─` IS
    // the number of columns it believes it has. A false zero here would be a fixture captured on
    // another grid, which would make every column assertion below meaningless.
    const widest = Math.max(...[...raw.matchAll(/─+/g)].map((m) => m[0].length));
    expect(widest).toBe(COLS);
  });

  it("reaches the card as a menu whose Submit row can be pressed", async () => {
    const menu = parseAuqMenu(await screenOf(raw));
    expect(menu, "the review screen must reach the card — otherwise the answers have no send button").not.toBeNull();
    expect(menu!.options.map((o) => o.index)).toEqual([1, 2]);
    expect(menu!.options[0]).toMatchObject({ label: "Submit answers", selected: true });
    expect(menu!.options[1]!.label).toBe("Cancel");
    // Both answers are on the screen the operator is confirming.
    expect(menu!.tabTitles).toEqual(["Pick a fruit", "Pick a colour"]);
  });

  it("shows both taken answers, so Submit is not a blind press", async () => {
    const screen = (await screenOf(raw)).join("\n");
    expect(screen).toContain("Review your answers");
    expect(screen).toMatch(/Apple/);
    expect(screen).toMatch(/Red/);
  });
});

describe("a buffer that missed the frames before it existed never heals itself", () => {
  // The measured mechanism behind obs 28 and behind what batch 8 called "persistent smearing".
  // MEASURED on the audit instance (2026-09-16 03:20): detaching a live direct-PTY pane to its own
  // window gave that window's parser buffer 48 BLANK rows and one two-digit fragment, while the raw
  // PTY bytes of the same second carried this whole screen. Claude Code repaints differentially and
  // moves with cursor-forward instead of writing spaces, so it never rewrites a cell it believes is
  // already correct: the missing rows are missing for good.
  // One statusline row rewritten in place, in the shape the live stream is made of: absolute
  // addressing, a cursor-forward move standing in for spaces, and no erase anywhere. Row 45 is
  // blank on the review screen, so on a full buffer this changes nothing the menu depends on.
  const ESC = "\u001b";
  const DIFFERENTIAL_REPAINT = `${ESC}[45;1H${ESC}[2m${ESC}[7C ctx: 4% ${ESC}[0m`;

  it("without the backlog, a live repaint leaves no menu to parse", async () => {
    const lines = await screenOf(DIFFERENTIAL_REPAINT);
    expect(parseAuqMenu(lines), "a blank screen must never be read as a menu").toBeNull();
    expect(lines.filter((l) => l.trim()).length).toBeLessThan(3);
  });

  it("with the backlog replayed first, the same repaint lands on a full screen", async () => {
    const lines = await screenOf(raw + DIFFERENTIAL_REPAINT);
    const menu = parseAuqMenu(lines);
    expect(menu, "backlog + live bytes is the screen the CLI is actually drawing").not.toBeNull();
    expect(menu!.options[0]!.label).toBe("Submit answers");
  });
});
