// B411 stage 2b: the Rust screen model's rows (`screen-frames.ts`) read through the subset of
// xterm's buffer API that PtyLiveStatus and the modules it calls use, so the parsers run unchanged
// on either source. What they read (every read, 2026-11-02): `term.cols` / `term.rows`;
// `buffer.active` `baseY`, `viewportY`, `getLine`, `getNullCell` (and `length`, `type`, `cursorX`,
// `cursorY` for completeness); a line's `length`, `translateToString(true)`, `getCell(x, cell)`; a
// cell's `getChars`, `getWidth`, `isDim`, `isBold`, `isItalic`, `isFgRGB`, `getFgColor` (and
// `isInverse`, `isFgPalette`, `isFgDefault`, `getCode`).
//
// Wide characters: the model is alacritty's, which gives an emoji two columns as Claude Code
// draws it; a wide cell reads width 2 and its right half width 0 with no chars, as in xterm. Two
// places where this reader and xterm can differ on the same bytes:
//  - a never-written blank inside a row: xterm's `getChars()` is "" there, this reader's " " (the
//    row text cannot tell them apart); every parser treats both as blank.
//  - trailing blanks: xterm's `translateToString(true)` keeps explicitly written trailing spaces,
//    the model trims them (the frame's `text`); the parsers trim or test patterns that do not end
//    in a space.
// The hidden pane xterm also differs from alacritty by what it keeps past a narrower grid after a
// shrink (stage 1: stale cells that `translateToString` still returns); the model reflows.

import type { ModelRow, ScreenFrameStore } from "@/lib/screen-frames";
import { FG_RGB } from "@/lib/screen-shadow";

/** The part of xterm's `IBufferCell` the parsers read. */
export interface ScreenCell {
  getChars(): string;
  getWidth(): number;
  getCode(): number;
  isDim(): number;
  isBold(): number;
  isItalic(): number;
  isInverse(): number;
  isFgRGB(): boolean;
  isFgPalette(): boolean;
  isFgDefault(): boolean;
  getFgColor(): number;
}

/** The part of xterm's `IBufferLine` the parsers read. */
export interface ScreenLine {
  readonly length: number;
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
  getCell(x: number, cell?: ScreenCell): ScreenCell | undefined;
}

/** The part of xterm's `IBuffer` the parsers read. */
export interface ScreenBuffer {
  readonly type: "normal" | "alternate";
  readonly baseY: number;
  readonly viewportY: number;
  readonly length: number;
  readonly cursorX: number;
  readonly cursorY: number;
  getLine(y: number): ScreenLine | undefined;
  getNullCell(): ScreenCell;
}

/** What the parsers read of a terminal: its grid and its active buffer (an xterm `Terminal` is one). */
export interface ScreenSource {
  readonly cols: number;
  readonly rows: number;
  readonly buffer: { readonly active: ScreenBuffer };
}

/** One row decoded to columns, once per row object (rows are replaced, never changed, by a frame). */
interface Decoded {
  chars: string[];
  width: Uint8Array;
  flags: Uint8Array;
  fg: Int32Array;
}

const DIM = 1;
const BOLD = 2;
const ITALIC = 4;
const INVERSE = 8;

const decodedRows = new WeakMap<ModelRow, Decoded>();

/** Decodes a row to `cols` columns: the text's code points in order, the irregular cells at their x. */
export function decodeRow(row: ModelRow, cols: number): Decoded {
  const cached = decodedRows.get(row);
  if (cached && cached.chars.length === cols) return cached;
  const chars: string[] = new Array(cols);
  const width = new Uint8Array(cols).fill(1);
  const flags = new Uint8Array(cols);
  const fg = new Int32Array(cols).fill(-1);
  const text = row.text;
  const irregular = row.cells;
  let k = 0; // the next irregular cell
  let p = 0; // the next UTF-16 index of the text
  for (let x = 0; x < cols; x++) {
    const irr = irregular && k < irregular.length && irregular[k]![0] === x ? irregular[k++]! : null;
    if (irr) {
      width[x] = irr[1];
      chars[x] = irr[2];
      p += irr[2].length;
      continue;
    }
    if (p >= text.length) {
      chars[x] = "";
      continue;
    }
    const cp = text.codePointAt(p)!;
    const n = cp > 0xffff ? 2 : 1;
    chars[x] = text.slice(p, p + n);
    p += n;
  }
  for (const [x, len, f, c] of row.runs) {
    for (let i = x; i < x + len && i < cols; i++) {
      flags[i] = f;
      fg[i] = c;
    }
  }
  const d = { chars, width, flags, fg };
  decodedRows.set(row, d);
  return d;
}

class FrameCell implements ScreenCell {
  d: Decoded | null = null;
  x = 0;
  getChars(): string {
    return this.d ? this.d.chars[this.x] ?? "" : "";
  }
  getWidth(): number {
    return this.d ? this.d.width[this.x]! : 1;
  }
  getCode(): number {
    const c = this.getChars();
    return c ? c.codePointAt(0)! : 0;
  }
  isDim(): number {
    return this.d ? this.d.flags[this.x]! & DIM : 0;
  }
  isBold(): number {
    return this.d ? this.d.flags[this.x]! & BOLD : 0;
  }
  isItalic(): number {
    return this.d ? this.d.flags[this.x]! & ITALIC : 0;
  }
  isInverse(): number {
    return this.d ? this.d.flags[this.x]! & INVERSE : 0;
  }
  private fgCode(): number {
    return this.d ? this.d.fg[this.x]! : -1;
  }
  isFgRGB(): boolean {
    return this.fgCode() >= FG_RGB;
  }
  isFgPalette(): boolean {
    const c = this.fgCode();
    return c >= 0 && c < 256;
  }
  isFgDefault(): boolean {
    return this.fgCode() === -1;
  }
  /** As xterm: the palette index, the 0xRRGGBB colour, or -1 for the default. */
  getFgColor(): number {
    const c = this.fgCode();
    return c < 0 ? -1 : c & FG_RGB ? c & 0xffffff : c;
  }
}

class FrameLine implements ScreenLine {
  constructor(
    private readonly row: ModelRow,
    readonly length: number,
  ) {}
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string {
    // The parsers' call: the row's own text.
    if (trimRight && startColumn === undefined && endColumn === undefined) return this.row.text;
    const d = decodeRow(this.row, this.length);
    const end = Math.min(endColumn ?? this.length, this.length);
    let out = "";
    for (let x = Math.max(0, startColumn ?? 0); x < end; x++) {
      if (d.width[x] === 0) continue;
      out += d.chars[x] || " ";
    }
    return trimRight ? out.trimEnd() : out;
  }
  getCell(x: number, cell?: ScreenCell): ScreenCell | undefined {
    if (x < 0 || x >= this.length) return undefined;
    const c = cell instanceof FrameCell ? cell : new FrameCell();
    c.d = decodeRow(this.row, this.length);
    c.x = x;
    return c;
  }
}

class FrameBuffer implements ScreenBuffer {
  constructor(private readonly store: ScreenFrameStore) {}
  get type(): "normal" | "alternate" {
    return this.store.alt ? "alternate" : "normal";
  }
  get baseY(): number {
    return this.store.history;
  }
  /** The hidden terminal is never scrolled back: its viewport is the screen. */
  get viewportY(): number {
    return this.store.history;
  }
  get length(): number {
    return this.store.rows.length;
  }
  get cursorX(): number {
    return this.store.cursor[0];
  }
  get cursorY(): number {
    return this.store.cursor[1];
  }
  getLine(y: number): ScreenLine | undefined {
    const row = this.store.rows[y];
    return row ? new FrameLine(row, this.store.cols) : undefined;
  }
  getNullCell(): ScreenCell {
    return new FrameCell();
  }
}

/** The store read as a terminal the parsers know. Live: it follows every frame the store applies. */
export function frameScreenSource(store: ScreenFrameStore): ScreenSource {
  const active = new FrameBuffer(store);
  return {
    get cols() {
      return store.cols;
    },
    get rows() {
      return store.height;
    },
    buffer: { active },
  };
}
