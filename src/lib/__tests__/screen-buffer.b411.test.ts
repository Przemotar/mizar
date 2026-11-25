// B411 stage 2b: the frame store applies the Rust model's frames as its module doc defines, and
// the buffer adapter reads them the way the parsers read xterm (wide and combining cells, style
// runs, colours, the buffer's geometry).

import { describe, it, expect } from "vitest";
import { ScreenFrameStore } from "../screen-frames";
import { frameScreenSource } from "../screen-buffer";
import { FG_RGB, type ScreenFrame, type FrameRow } from "../screen-shadow";

function frame(over: Partial<ScreenFrame> & { lines: FrameRow[] }): ScreenFrame {
  return { seq: 1, full: false, cols: 10, rows: 3, history: 0, alt: false, cursor: [0, 0], shift: 0, ...over };
}

describe("ScreenFrameStore", () => {
  it("drops change frames until its first full frame, then applies shift, pad and rows", () => {
    const s = new ScreenFrameStore();
    expect(s.apply(frame({ lines: [{ i: 0, text: "early", runs: [] }] }))).toBe(false);
    expect(s.ready).toBe(false);
    expect(s.apply(frame({ full: true, lines: [{ i: 0, text: "one", runs: [] }, { i: 2, text: "three", runs: [] }] }))).toBe(true);
    expect(s.rows.map((r) => r.text)).toEqual(["one", "", "three"]);
    // Two rows scroll into a scrollback of 2: the old top rows shift out of the base.
    s.apply(frame({ seq: 2, history: 2, shift: 0, lines: [{ i: 3, text: "four", runs: [] }, { i: 4, text: "five", runs: [] }] }));
    expect(s.rows.map((r) => r.text)).toEqual(["one", "", "three", "four", "five"]);
    s.apply(frame({ seq: 3, history: 2, shift: 1, lines: [{ i: 4, text: "six", runs: [] }] }));
    expect(s.rows.map((r) => r.text)).toEqual(["", "three", "four", "five", "six"]);
    // A full frame starts over.
    s.apply(frame({ seq: 4, full: true, rows: 2, lines: [{ i: 1, text: "fresh", runs: [] }] }));
    expect(s.rows.map((r) => r.text)).toEqual(["", "fresh"]);
    expect(s.version).toBe(4);
  });
});

describe("the frame buffer adapter", () => {
  function source(lines: FrameRow[], over: Partial<ScreenFrame> = {}) {
    const s = new ScreenFrameStore();
    s.apply(frame({ full: true, lines, ...over }));
    return frameScreenSource(s);
  }

  it("has the geometry of the frame: baseY = viewportY = the scrollback, the cursor, the buffer type", () => {
    const src = source([{ i: 4, text: "x", runs: [] }], { history: 2, rows: 3, cols: 12, cursor: [5, 1], alt: true });
    const buf = src.buffer.active;
    expect([src.cols, src.rows, buf.baseY, buf.viewportY, buf.length]).toEqual([12, 3, 2, 2, 5]);
    expect([buf.cursorX, buf.cursorY, buf.type]).toEqual([5, 1, "alternate"]);
    expect(buf.getLine(4)?.translateToString(true)).toBe("x");
    expect(buf.getLine(5)).toBeUndefined();
    expect(buf.getLine(4)?.getCell(12)).toBeUndefined();
  });

  it("a wide char has width 2 and its right half width 0 with no chars, as in xterm", () => {
    const src = source([{ i: 0, text: "a中b", runs: [], cells: [[1, 2, "中"], [2, 0, ""]] }]);
    const line = src.buffer.active.getLine(0)!;
    const cell = src.buffer.active.getNullCell();
    const at = (x: number) => {
      const c = line.getCell(x, cell)!;
      return [c.getChars(), c.getWidth()];
    };
    expect([at(0), at(1), at(2), at(3), at(4)]).toEqual([["a", 1], ["中", 2], ["", 0], ["b", 1], ["", 1]]);
    expect(line.translateToString(true)).toBe("a中b");
    expect(line.translateToString(false)).toBe("a中b      ");
    expect(line.translateToString(true, 1, 3)).toBe("中");
  });

  it("an emoji (two UTF-16 units, two columns) and a combining mark stay on their cells", () => {
    const src = source([{ i: 0, text: "x\u{1F600}yéz", runs: [], cells: [[1, 2, "\u{1F600}"], [2, 0, ""], [4, 1, "é"]] }]);
    const line = src.buffer.active.getLine(0)!;
    const chars = Array.from({ length: 6 }, (_, x) => line.getCell(x)!.getChars());
    expect(chars).toEqual(["x", "\u{1F600}", "", "y", "é", "z"]);
    expect(line.getCell(1)!.getCode()).toBe(0x1f600);
  });

  it("style runs: dim / bold / italic / inverse flags and the foreground as xterm reports it", () => {
    const src = source([
      {
        i: 0,
        text: "abcdefgh",
        runs: [
          [0, 2, 1, -1],
          [2, 1, 2 | 4, 246],
          [3, 2, 8, FG_RGB | 0x999999],
        ],
      },
    ]);
    const line = src.buffer.active.getLine(0)!;
    const c = (x: number) => line.getCell(x)!;
    expect([c(0).isDim(), c(1).isDim(), c(2).isDim()].map(Boolean)).toEqual([true, true, false]);
    expect([Boolean(c(2).isBold()), Boolean(c(2).isItalic()), c(2).isFgPalette(), c(2).getFgColor()]).toEqual([true, true, true, 246]);
    expect([Boolean(c(3).isInverse()), c(3).isFgRGB(), c(3).isFgPalette(), c(3).getFgColor()]).toEqual([true, true, false, 0x999999]);
    expect([c(5).isFgDefault(), c(5).getFgColor(), c(5).isDim()]).toEqual([true, -1, 0]);
  });

  it("one recycled cell serves every getCell, like xterm's getNullCell", () => {
    const src = source([{ i: 0, text: "ab", runs: [[1, 1, 2, -1]] }]);
    const cell = src.buffer.active.getNullCell();
    const line = src.buffer.active.getLine(0)!;
    expect(line.getCell(0, cell)).toBe(cell);
    expect(cell.getChars()).toBe("a");
    expect(line.getCell(1, cell)).toBe(cell);
    expect([cell.getChars(), Boolean(cell.isBold())]).toEqual(["b", true]);
  });

  it("follows the store: a new frame is read through the same source", () => {
    const s = new ScreenFrameStore();
    const src = frameScreenSource(s);
    s.apply(frame({ full: true, lines: [{ i: 0, text: "before", runs: [] }] }));
    expect(src.buffer.active.getLine(0)?.translateToString(true)).toBe("before");
    s.apply(frame({ seq: 2, lines: [{ i: 0, text: "after", runs: [] }] }));
    expect(src.buffer.active.getLine(0)?.translateToString(true)).toBe("after");
  });
});
