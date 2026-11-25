// B411 stage 2b, part 1: the parsers read the Rust screen model's frames as they read the hidden
// xterm. Every raw capture of the parity corpus goes through BOTH sources: the bytes through
// @xterm/headless (the pane's emulator), and the frames the app's screen model built from the same
// bytes (`tests/fixtures/screen-frames/*.frames.json`, `scripts/screen-frame-fixtures.mjs`) through
// `ScreenFrameStore` + the buffer adapter. At every frame (after each 512-byte chunk) the poll's
// reads and every parser verdict must be the same.
// B411 part 2a: the corpus also has synthesised captures (scripts/synth-screen-captures.mjs) that
// reach more than 200 rows of scrollback, the alt screen and back, and resizes mid-stream (the
// fixture's `resizes`, replayed on both sides at the same byte offsets).

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ScreenFrameStore } from "../screen-frames";
import { frameScreenSource, type ScreenSource } from "../screen-buffer";
import type { ScreenFrame } from "../screen-shadow";
import { screenVerdicts, VERDICT_KEYS } from "./screen-verdicts.fixture";

const ROOT = resolve(__dirname, "../../..");
const DIR = resolve(ROOT, "tests/fixtures/screen-frames");

interface FrameFixture {
  source: string;
  cols: number;
  rows: number;
  chunk: number;
  /** The grid takes `cols` x `rows` once the first `at` bytes are in (a pane resized mid-stream). */
  resizes?: { at: number; cols: number; rows: number }[];
  /** `sync`: built while a synchronized update (`ESC[?2026h`) was open. */
  frames: { at: number; sync?: boolean; frame: ScreenFrame }[];
}

// xterm's translateToString(true) keeps written trailing spaces; the model trims U+0020 only (not
// the no-break space Claude Code writes after its prompt glyph), so only U+0020 is trimmed here.
const trimSpaces = (l: string) => l.replace(/ +$/, "");
const trimmed = (lines: string[]) => lines.map(trimSpaces);

const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith(".frames.json"))
  .sort()
  .map((f) => ({ name: f.replace(/\.frames\.json$/, ""), fx: JSON.parse(readFileSync(resolve(DIR, f), "utf8")) as FrameFixture }));

/**
 * B411 part 2a, MEASURED on synth-resize: after a resize that GROWS the grid, alacritty and xterm.js
 * disagree - emulator semantics, not a stale xterm and not a bug in the model's code:
 * (1) rows added at the bottom: alacritty always pulls them from the scrollback (moving the screen
 *     down); xterm.js adds blank rows instead when the cursor is above the last row (Claude Code's
 *     prompt sits 3 rows up). The viewport stays shifted until the content scrolls the gap away.
 * (2) a wider grid re-joins rows: an erase from column 0 (`ESC[J`, `ESC[2K`) ends a wrapped row in
 *     xterm.js (`isWrapped` cleared); alacritty keeps the wrap flag on the row above, so a later
 *     grow joins two rows xterm.js keeps apart (scrollback only).
 * So the viewport, every verdict and every cell are compared everywhere except for
 * `GROW_WINDOW` bytes after each growing resize (MEASURED: the viewport is back in step at 48640
 * and 56320, 3643 and 2999 bytes after the grows at 44997 and 53321); the scrollback is compared
 * up to the first grow and only counted after it (class 2 stays). Part 2b reads the model only
 * after Claude Code's post-resize repaint, and needs a real resize capture.
 */
const GROW_WINDOW = 4096;

/**
 * B445: the captures whose resizes are NOT followed by a full redraw (synthesised turns), so the
 * emulators' grow semantics above show. The REAL ones (real-resize-*, Claude Code 2.1.316 on
 * Windows) redraw from `ESC[2J` after every resize, and were MEASURED equal after each grow, the
 * scrollback included: they are compared everywhere, with no window.
 */
const GROWS_WITHOUT_REDRAW = new Set(["synth-resize"]);

/** The byte offsets of the resizes that make the grid smaller in either direction. */
function shrinksOf(fx: FrameFixture): number[] {
  let size = { cols: fx.cols, rows: fx.rows };
  const out: number[] = [];
  for (const r of fx.resizes ?? []) {
    if (r.cols < size.cols || r.rows < size.rows) out.push(r.at);
    size = r;
  }
  return out;
}

/** The byte offsets of the resizes that make the grid larger in either direction. */
function growsOf(fx: FrameFixture): number[] {
  let size = { cols: fx.cols, rows: fx.rows };
  const out: number[] = [];
  for (const r of fx.resizes ?? []) {
    if (r.cols > size.cols || r.rows > size.rows) out.push(r.at);
    size = r;
  }
  return out;
}

async function replayBoth(fx: FrameFixture, onCheckpoint: (xterm: ScreenSource, model: ScreenSource, at: number, sync: boolean) => void) {
  const raw = new Uint8Array(readFileSync(resolve(ROOT, fx.source)));
  const { default: pkg } = await import("@xterm/headless");
  const term = new pkg.Terminal({ cols: fx.cols, rows: fx.rows, allowProposedApi: true, scrollback: 200 });
  const store = new ScreenFrameStore();
  const model = frameScreenSource(store);
  let fed = 0;
  const resizes = [...(fx.resizes ?? [])];
  const feedTo = async (to: number) => {
    await new Promise<void>((res) => term.write(raw.subarray(fed, to), res));
    fed = to;
  };
  for (const { at, sync, frame } of fx.frames) {
    while (resizes.length && resizes[0].at <= at) {
      const r = resizes.shift()!;
      await feedTo(r.at);
      term.resize(r.cols, r.rows);
    }
    await feedTo(at);
    expect(store.apply(frame)).toBe(true);
    onCheckpoint(term as unknown as ScreenSource, model, at, sync === true);
  }
  term.dispose();
}

describe("B411 stage 2b: the parsers read the frames as they read the hidden xterm", () => {
  it("has a frame fixture for every capture of the corpus", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(12);
    // The synthesised captures reach what the real ones do not.
    const reach = (name: string) => fixtures.find((f) => f.name === name)?.fx;
    expect(Math.max(...reach("synth-scrollback-classic")!.frames.map((f) => f.frame.history))).toBe(200);
    expect(reach("synth-scrollback-classic")!.frames.some((f) => f.frame.shift > 0)).toBe(true);
    const alt = reach("synth-alt-switch")!.frames.map((f) => f.frame.alt);
    expect(alt.some((a, i) => i > 0 && alt[i - 1] && !a)).toBe(true);
    expect(reach("synth-resize")!.resizes?.length).toBe(3);
    // B445: real resizes while Claude Code streams (the redraw for the new size follows each).
    expect(reach("real-resize-read-cc2.1.316-win")!.resizes?.length).toBe(6);
    expect(reach("real-resize-shadow-cc2.1.316-win")!.resizes?.length).toBe(3);
  });

  for (const { name, fx } of fixtures) {
    it(`${name}: every read and every verdict is the same at every frame`, async () => {
      const diffs: string[] = [];
      let checkpoints = 0;
      let compared = 0;
      let scrollbackDivergent = 0;
      const grows = GROWS_WITHOUT_REDRAW.has(name) ? growsOf(fx) : [];
      const shrinks = shrinksOf(fx);
      let shrinkFrames = 0;
      await replayBoth(fx, (xterm, model, at, sync) => {
        checkpoints++;
        // Mid-update the model holds the bytes (the last complete screen); @xterm/headless applies
        // them as they come (a half-drawn screen, what s842 obs 25's settle gate exists for).
        if (sync) return;
        // Right after a growing resize the viewport may sit shifted (class 1 above).
        if (grows.some((g) => at >= g && at <= g + GROW_WINDOW)) return;
        // B445, MEASURED on the real captures: the frame AT a shrink (the grid smaller, no byte
        // since) differs by the leftover cells: xterm.js keeps a row's cells past the new width
        // (`translateToString` still reads them) where alacritty cuts them. The redraw that follows
        // (`ESC[2J`) erases them, and the next frame agrees again.
        if (shrinks.includes(at)) {
          shrinkFrames++;
          return;
        }
        compared++;
        expect(model.cols).toBe(xterm.cols);
        expect(model.rows).toBe(xterm.rows);
        const a = screenVerdicts(xterm);
        const b = screenVerdicts(model);
        for (const k of VERDICT_KEYS) {
          // xterm's translateToString(true) keeps explicitly written trailing spaces; the model trims.
          const va = k === "lines" ? trimmed(a.lines) : k === "reader" ? { ...a.reader, lines: trimmed(a.reader.lines) } : a[k];
          const ja = JSON.stringify(va);
          const jb = JSON.stringify(b[k]);
          if (ja !== jb) diffs.push(`@${at} ${k}\n  xterm: ${ja.slice(0, 600)}\n  model: ${jb.slice(0, 600)}`);
        }
        diffs.push(...cellDiffs(xterm, model).map((d) => `@${at} ${d}`));
        const back = scrollbackDiffs(xterm, model);
        if (grows.length && at >= grows[0]) {
          if (back.length) scrollbackDivergent++;
        } else diffs.push(...back.map((d) => `@${at} ${d}`));
      });
      expect(checkpoints).toBe(fx.frames.length);
      expect(compared).toBeGreaterThan(0);
      // The scrollback divergence after a grow is measured (class 2); one that went away is news:
      // compare the scrollback there too and update the note.
      if (grows.length) expect(scrollbackDivergent).toBeGreaterThan(0);
      // Only the frames at a shrink are left out; the rest of the resize is compared.
      expect(shrinkFrames).toBeLessThanOrEqual(shrinks.length);
      expect(diffs, diffs.slice(0, 6).join("\n")).toEqual([]);
    });
  }
});

/** Every non-blank cell of the viewport: chars, width, dim / bold / italic, foreground. */
function cellDiffs(xterm: ScreenSource, model: ScreenSource): string[] {
  const out: string[] = [];
  const bx = xterm.buffer.active;
  const bm = model.buffer.active;
  for (let r = 0; r < xterm.rows; r++) {
    const lx = bx.getLine(bx.baseY + r);
    const lm = bm.getLine(bm.baseY + r);
    for (let x = 0; x < xterm.cols; x++) {
      const cx = lx?.getCell(x);
      const cm = lm?.getCell(x);
      const wx = cx?.getWidth() ?? 1;
      const wm = cm?.getWidth() ?? 1;
      const blank = (c: typeof cx) => !(c?.getChars() ?? "").trim();
      if (wx !== wm) out.push(`row ${r} col ${x} width xterm ${wx} model ${wm}`);
      if (blank(cx) && blank(cm)) continue;
      const fx = (c: NonNullable<typeof cx>) =>
        `${c.getChars()}|${c.isDim() ? "d" : ""}${c.isBold() ? "b" : ""}${c.isItalic() ? "i" : ""}|${c.isFgDefault() ? "-" : `${c.isFgRGB() ? "#" : "p"}${c.getFgColor()}`}`;
      const a = cx ? fx(cx) : "none";
      const b = cm ? fx(cm) : "none";
      if (a !== b) out.push(`row ${r} col ${x} cell xterm ${a} model ${b}`);
      if (out.length > 20) return out;
    }
  }
  return out;
}

/** The scrollback rows' text, aligned from the bottom (the two may differ by blank rows on top). */
function scrollbackDiffs(xterm: ScreenSource, model: ScreenSource): string[] {
  const ax = rowsAboveOf(xterm);
  const am = rowsAboveOf(model);
  const out: string[] = [];
  for (let k = 1; k <= Math.max(ax.length, am.length); k++) {
    const a = ax[ax.length - k] ?? "";
    const b = am[am.length - k] ?? "";
    if (a !== b) out.push(`scrollback -${k} xterm ${JSON.stringify(a)} model ${JSON.stringify(b)}`);
    if (out.length > 20) return out;
  }
  return out;
}

function rowsAboveOf(src: ScreenSource): string[] {
  const buf = src.buffer.active;
  const out: string[] = [];
  for (let r = 0; r < buf.baseY; r++) out.push(trimSpaces(buf.getLine(r)?.translateToString(true) ?? ""));
  return out;
}
