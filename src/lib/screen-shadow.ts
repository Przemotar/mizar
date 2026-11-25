// B411 stage 2a: the dev-only parity watch between the Rust screen model's frames
// (`src-tauri/src/screen_model.rs`, `screen-frame:<session>`) and the hidden xterm the parsers read
// today (PtyLiveStatus). Off unless the app runs with `LC_SCREEN_MODEL=shadow`: one cached IPC
// call per app run, nothing else. When on, each pane keeps the frame rows, and once the session
// has been quiet (no new bytes, no new frame) the two screens are compared row by row - text and
// style runs - and a mismatch goes to the app log (count + the first differing row), so the parity
// can be watched on real sessions before stage 2b moves the parsers onto the frames.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** One style run: [x, len, flags (1 dim, 2 bold, 4 italic, 8 inverse), fg (-1, 0..255, RGB_BIT|rgb)]. */
export type Run = [number, number, number, number];
export interface FrameRow {
  i: number;
  text: string;
  runs: Run[];
  cells?: [number, number, string][];
}
export interface ScreenFrame {
  seq: number;
  full: boolean;
  cols: number;
  rows: number;
  history: number;
  alt: boolean;
  cursor: [number, number];
  shift: number;
  lines: FrameRow[];
}
export interface ShadowRow {
  text: string;
  runs: Run[];
}

export const FG_RGB = 0x1000000;
const EMPTY: ShadowRow = { text: "", runs: [] };

/** A frame applied to the rows a consumer holds, in the order the Rust module doc defines. */
export function applyFrame(rows: ShadowRow[], f: ScreenFrame): ShadowRow[] {
  const out = f.full ? [] : rows.slice(Math.min(f.shift, rows.length));
  const len = f.history + f.rows;
  if (out.length > len) out.length = len;
  while (out.length < len) out.push(EMPTY);
  for (const l of f.lines) out[l.i] = { text: l.text, runs: l.runs };
  return out;
}

/** The parts of an xterm cell / line / buffer the comparison reads (structural, for tests). */
export interface CellLike {
  getWidth(): number;
  isDim(): number;
  isBold(): number;
  isItalic(): number;
  isInverse(): number;
  isFgRGB(): boolean;
  isFgPalette(): boolean;
  getFgColor(): number;
}
export interface LineLike {
  translateToString(trim: boolean): string;
  getCell(x: number, cell?: CellLike): CellLike | undefined;
}

/** An xterm row the way the Rust model writes one: trimmed text + style runs. */
export function xtermRow(line: LineLike | undefined, cols: number, cell?: CellLike): ShadowRow {
  if (!line) return EMPTY;
  // B446: U+0020 only, as the model trims (`trim_end_matches(' ')`). `trimEnd()` also took the
  // no-break space Claude Code writes after its prompt glyph, so every session logged a false
  // mismatch on the prompt row ("❯" against "❯ ").
  const text = line.translateToString(true).replace(/ +$/, "");
  const runs: Run[] = [];
  for (let x = 0; x < cols; x++) {
    const c = line.getCell(x, cell);
    if (!c || c.getWidth() === 0) continue;
    const flags = (c.isDim() ? 1 : 0) | (c.isBold() ? 2 : 0) | (c.isItalic() ? 4 : 0) | (c.isInverse() ? 8 : 0);
    const fg = c.isFgRGB() ? FG_RGB | c.getFgColor() : c.isFgPalette() ? c.getFgColor() : -1;
    if (flags === 0 && fg === -1) continue;
    const last = runs[runs.length - 1];
    if (last && last[0] + last[1] === x && last[2] === flags && last[3] === fg) last[1]++;
    else runs.push([x, 1, flags, fg]);
  }
  return { text, runs };
}

const sameRuns = (a: Run[], b: Run[]) =>
  a.length === b.length && a.every((r, k) => r[0] === b[k][0] && r[1] === b[k][1] && r[2] === b[k][2] && r[3] === b[k][3]);

export interface ShadowResult {
  compared: number;
  differing: number;
  /** The first differing row, counted from the bottom (-1 = the last screen row). */
  first?: { row: number; kind: "text" | "style"; xterm: string; rust: string };
}

/** Both screens aligned from the bottom (scrollback lengths may differ by blank rows). */
export function compareRows(xterm: ShadowRow[], rust: ShadowRow[]): ShadowResult {
  const n = Math.min(xterm.length, rust.length);
  const res: ShadowResult = { compared: n, differing: 0 };
  for (let k = 1; k <= n; k++) {
    const a = xterm[xterm.length - k];
    const b = rust[rust.length - k];
    const kind = a.text !== b.text ? "text" : sameRuns(a.runs, b.runs) ? null : "style";
    if (!kind) continue;
    res.differing++;
    if (!res.first) {
      res.first =
        kind === "text"
          ? { row: -k, kind, xterm: a.text, rust: b.text }
          : { row: -k, kind, xterm: JSON.stringify(a.runs), rust: JSON.stringify(b.runs) };
    }
  }
  return res;
}

let modeAsked: Promise<string> | null = null;
/** What `LC_SCREEN_MODEL` turns on ("off", "frames", "shadow", "read"); asked once per app run. */
export function screenModelMode(): Promise<string> {
  modeAsked ??= invoke<string>("screen_model_mode")
    .then((m) => (typeof m === "string" ? m : "off"))
    .catch(() => "off");
  return modeAsked;
}

/** How long the session must be quiet before the two screens are held side by side. */
export const SETTLE_MS = 600;

/** The hidden xterm, as far as the watch reads it. */
export interface ShadowTerm {
  cols: number;
  rows: number;
  buffer: { active: { baseY: number; getLine(i: number): LineLike | undefined; getNullCell(): CellLike } };
  write(data: string, cb?: () => void): void;
}

/**
 * Starts the watch for one pane; returns its stop. `lastDataAt` = when the pane last fed bytes to
 * its xterm. A no-op unless the app runs with `LC_SCREEN_MODEL=shadow`.
 */
export function watchScreenShadow(sessionId: string, term: ShadowTerm, lastDataAt: () => number): () => void {
  let stopped = false;
  let unlisten: (() => void) | null = null;
  let timer: number | null = null;
  let rows: ShadowRow[] = [];
  let frame: ScreenFrame | null = null;
  let lastFrameAt = 0;
  let checks = 0;
  let mismatches = 0;

  const log = (message: string) => invoke("log_frontend_info", { message }).catch(() => {});

  const check = () => {
    timer = null;
    if (stopped || !frame) return;
    const quietFor = Date.now() - Math.max(lastDataAt(), lastFrameAt);
    if (quietFor < SETTLE_MS) {
      timer = window.setTimeout(check, SETTLE_MS - quietFor);
      return;
    }
    const f = frame;
    // xterm parses asynchronously: an empty write's callback runs after every queued byte.
    term.write("", () => {
      if (stopped) return;
      checks++;
      if (term.cols !== f.cols || term.rows !== f.rows) {
        mismatches++;
        log(`screen-shadow ${sessionId} seq ${f.seq}: geometry xterm ${term.cols}x${term.rows} rust ${f.cols}x${f.rows}`);
        return;
      }
      const buf = term.buffer.active;
      const cell = buf.getNullCell();
      const xt: ShadowRow[] = [];
      for (let r = 0; r < buf.baseY + term.rows; r++) xt.push(xtermRow(buf.getLine(r), term.cols, cell));
      const res = compareRows(xt, rows);
      if (res.differing > 0) {
        mismatches++;
        const d = res.first!;
        log(
          `screen-shadow ${sessionId} seq ${f.seq}: ${res.differing} of ${res.compared} rows differ ` +
            `(${mismatches} of ${checks} checks); first: row ${d.row} ${d.kind} xterm ${JSON.stringify(d.xterm)} rust ${JSON.stringify(d.rust)}`,
        );
      }
    });
  };

  void screenModelMode().then((mode) => {
    if (stopped || mode !== "shadow") return;
    listen<ScreenFrame>(`screen-frame:${sessionId}`, (evt) => {
      if (stopped || !evt.payload) return;
      // Frames are changes against the previous one: this pane starts at the full frame it asked for.
      if (!frame && !evt.payload.full) return;
      rows = applyFrame(rows, evt.payload);
      frame = evt.payload;
      lastFrameAt = Date.now();
      if (timer === null) timer = window.setTimeout(check, SETTLE_MS);
    })
      .then((un) => {
        if (stopped) return un();
        unlisten = un;
        return invoke("screen_model_full_frame", { sessionId });
      })
      .catch(() => {});
  });

  return () => {
    stopped = true;
    if (timer !== null) window.clearTimeout(timer);
    unlisten?.();
    if (checks > 0) log(`screen-shadow ${sessionId}: ${mismatches} of ${checks} checks differed`);
  };
}
