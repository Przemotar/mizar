// s842 batch 11, point 3 — O25 (was a duplicate O15 until s849) measured, on the bytes rather than on a description.
//
// Batch 10 found that Claude Code's review screen erases the Submit row to end-of-line and does NOT
// erase the row below it, so whatever a previous frame left past column 12 of that row stays on the
// screen: `2. Cancel` renders as `2. Cancelbout this` over a previous `2. Chat about this`. It filed
// the finding as upstream and cosmetic. This file turns both halves into measurements.
//
// The bytes, verbatim from `auq-review-screen.bytes` (CC 2.1.273):
//
//     ❯ ESC[3G 1 ESC[6G Submit answers ESC[K      ← erased to end of line
//       ESC[2C ESC[1B 2. ESC[6G Cancel            ← no ESC[K anywhere on the row
//
// What is fixable here is nothing: a terminal cannot erase cells the program never asked it to
// erase, and guessing where a label ends would corrupt the labels that are correct. What CAN be
// pinned is the consequence — that a smeared last row never costs the operator the press. The card
// drives by CARET MOVES, not by label text, so the screen stays drivable while it looks wrong.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseAuqMenu, auqSelectKeys } from "../pty-auq";

const FIXTURE = resolve(__dirname, "../tui-fixtures/auq-review-screen.bytes");
const raw = readFileSync(FIXTURE, "utf8");
const ESC = "";

async function screenOf(bytes: string, cols = 200, rows = 50): Promise<string[]> {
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

describe("O25 — the last option row of the review screen is drawn without an erase", () => {
  it("the CLI erases the Submit row and not the Cancel row (the defect, in its own bytes)", () => {
    // Anchored on the two rows as the CLI wrote them, so this fails the day CC starts erasing.
    expect(raw).toContain(`Submit answers${ESC}[K`);
    const cancelRow = raw
      .slice(raw.indexOf("Submit answers"), raw.indexOf("Cancel") + "Cancel".length)
      .split(/[\r\n]/)
      .pop();
    expect(cancelRow).toContain("Cancel");
    expect(cancelRow).not.toContain(`${ESC}[K`);
  });

  it("over a longer previous row the residue survives — `Cancel` + what was past column 12", async () => {
    // The owner-visible shape, reproduced: the previous frame's exit option, then the CLI's own
    // bytes for the Cancel row replayed in place, with no erase of its own.
    const previous = `${ESC}[10;1H  2. Chat about this`;
    const redraw = `${ESC}[10;1H${ESC}[2C2.${ESC}[6GCancel`;
    const [row] = (await screenOf(previous + redraw)).filter((l) => l.includes("Cancel"));
    expect(row.trim()).toBe("2. Cancelbout this");
  });

  it("and the same row on a CLEARED screen is clean — the residue is the previous frame, not us", async () => {
    const redraw = `${ESC}[2J${ESC}[10;1H${ESC}[2C2.${ESC}[6GCancel`;
    const [row] = (await screenOf(redraw)).filter((l) => l.includes("Cancel"));
    expect(row.trim()).toBe("2. Cancel");
  });
});

describe("O25 stays cosmetic: a smeared row does not cost the press", () => {
  it("the menu still parses, and the keys that submit it are caret moves, not labels", async () => {
    // The whole review screen, then its Cancel row redrawn the way the CLI redraws it — over a
    // longer previous label, with no erase. The row is found rather than assumed, so this keeps
    // measuring the right row if the fixture is ever recaptured.
    const cancelRow = (await screenOf(raw)).findIndex((l) => l.includes("Cancel")) + 1;
    expect(cancelRow).toBeGreaterThan(0);
    const smeared =
      raw +
      `${ESC}[${cancelRow};1H  2. Chat about this` +
      `${ESC}[${cancelRow};1H${ESC}[2C2.${ESC}[6GCancel`;
    const lines = await screenOf(smeared);
    expect(lines.find((l) => l.includes("Cancel"))!.trim()).toBe("2. Cancelbout this");
    const menu = parseAuqMenu(lines);
    expect(menu, "a smeared last row must not cost the card its menu").not.toBeNull();
    expect(menu!.options.map((o) => o.index)).toEqual([1, 2]);
    // Submit is row 1 and holds the caret: the press is `Enter` with a zero move, whatever the
    // row below it happens to read.
    expect(menu!.options[0]).toMatchObject({ label: "Submit answers", selected: true });
    const caretIdx = menu!.options.findIndex((o) => o.selected);
    const submitIdx = menu!.options.findIndex((o) => o.index === 1);
    expect(auqSelectKeys(submitIdx - caretIdx)).toBe("\r");
  });
});
