// B411 stage 2a: the shadow watch's pure parts - applying frames, reading an xterm row the way the
// Rust model writes one, the bottom-aligned comparison - and that it stays silent while off.
import { describe, expect, it, vi, beforeEach } from "vitest";
import headless from "@xterm/headless";

const invoke = vi.fn();
const listen = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: (...a: unknown[]) => listen(...a) }));

import { applyFrame, compareRows, xtermRow, FG_RGB, watchScreenShadow, type ScreenFrame, type ShadowTerm } from "./screen-shadow";

const frame = (p: Partial<ScreenFrame>): ScreenFrame => ({
  seq: 1,
  full: false,
  cols: 10,
  rows: 3,
  history: 0,
  alt: false,
  cursor: [0, 0],
  shift: 0,
  lines: [],
  ...p,
});

async function xterm(text: string, cols = 30, rows = 4) {
  const t = new headless.Terminal({ cols, rows, allowProposedApi: true, scrollback: 200 });
  await new Promise<void>((res) => t.write(text, res));
  return t;
}

describe("applyFrame", () => {
  it("starts from nothing on a full frame and pads to history + rows", () => {
    const rows = applyFrame([{ text: "stale", runs: [] }], frame({ full: true, lines: [{ i: 1, text: "b", runs: [] }] }));
    expect(rows.map((r) => r.text)).toEqual(["", "b", ""]);
  });

  it("drops shifted rows from the top before the changed rows land", () => {
    const start = ["s0", "s1", "a", "b", "c"].map((text) => ({ text, runs: [] }));
    const rows = applyFrame(start, frame({ history: 2, shift: 1, lines: [{ i: 4, text: "d", runs: [] }] }));
    expect(rows.map((r) => r.text)).toEqual(["s1", "a", "b", "c", "d"]);
  });

  it("cuts the end when the buffer got shorter", () => {
    const start = ["a", "b", "c", "d"].map((text) => ({ text, runs: [] }));
    expect(applyFrame(start, frame({ rows: 2 })).map((r) => r.text)).toEqual(["a", "b"]);
  });
});

describe("xtermRow", () => {
  it("reads text trimmed and style runs the way the Rust model encodes them", async () => {
    const E = "\x1b[";
    const t = await xterm(`${E}2mdim${E}22m ${E}1;3mbi${E}0m ${E}38;2;153;153;153mg${E}38;5;245mp${E}0m 中x   `);
    const buf = t.buffer.active;
    const row = xtermRow(buf.getLine(0), t.cols, buf.getNullCell());
    expect(row.text).toBe("dim bi gp 中x");
    expect(row.runs).toEqual([
      [0, 3, 1, -1],
      [4, 2, 6, -1],
      [7, 1, 0, FG_RGB | 0x999999],
      [8, 1, 0, 245],
    ]);
    t.dispose();
  });

  it("B446: trims only U+0020, keeping the no-break space after the prompt glyph (as the model does)", async () => {
    // Claude Code's prompt row: the glyph, a no-break space, then cursor moves and spaces.
    const t = await xterm("❯    ");
    const buf = t.buffer.active;
    expect(xtermRow(buf.getLine(0), t.cols, buf.getNullCell()).text).toBe("❯ ");
    // The model's row for the same screen ("❯ ") compares equal: no mismatch logged.
    const res = compareRows([xtermRow(buf.getLine(0), t.cols, buf.getNullCell())], [{ text: "❯ ", runs: [] }]);
    expect(res.differing).toBe(0);
    t.dispose();
  });

  it("an absent line is an empty row", () => {
    expect(xtermRow(undefined, 10)).toEqual({ text: "", runs: [] });
  });
});

describe("compareRows", () => {
  const r = (text: string, runs: [number, number, number, number][] = []) => ({ text, runs });

  it("aligns from the bottom and counts text and style differences", () => {
    const xt = [r("blank above"), r("a"), r("b", [[0, 1, 1, -1]]), r("c")];
    const rust = [r("a"), r("b"), r("C")];
    const res = compareRows(xt, rust);
    expect(res.compared).toBe(3);
    expect(res.differing).toBe(2);
    expect(res.first).toEqual({ row: -1, kind: "text", xterm: "c", rust: "C" });
  });

  it("equal screens differ nowhere", () => {
    expect(compareRows([r("x")], [r("x")]).differing).toBe(0);
  });
});

describe("watchScreenShadow", () => {
  beforeEach(() => {
    invoke.mockReset();
    listen.mockReset();
  });

  it("does not listen for frames unless the app runs in shadow mode", async () => {
    invoke.mockResolvedValue("off");
    const t = await xterm("x");
    const stop = watchScreenShadow("s1", t as unknown as ShadowTerm, () => 0);
    await new Promise((res) => setTimeout(res, 0));
    expect(listen).not.toHaveBeenCalled();
    stop();
    t.dispose();
  });
});
