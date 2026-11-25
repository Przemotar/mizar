#!/usr/bin/env node
// B411 stage 1 (spike): the differential harness. The same raw PTY bytes go through
// @xterm/headless (the emulator the launcher's hidden pane terminal runs today) and through a Rust
// emulator (`src-tauri/examples/vt_parity_dump.rs`), and the screens are compared: row text,
// per-cell attributes (dim, bold, italic, foreground as palette index or RGB, width), the
// scrollback, and the verdicts the TS parsers derive from them (`rowIsDimText`, `rowIsMutedText`,
// `styledRowText`).
//
// Build the dump once (dev profile, never part of the release binary):
//   cargo build --manifest-path src-tauri/Cargo.toml --example vt_parity_dump
// Then:
//   node scripts/vt-parity.mjs [--verbose] [--json out.json]
// Exit code 1 when a capture of the corpus (not a +resize or synthetic probe) differs.
// The dump binary is looked up under $CARGO_TARGET_DIR (or src-tauri/target)/debug/examples.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import headless from "@xterm/headless";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// The parsers are TypeScript with `@/` imports and extensionless relative imports (Vite style).
// Node strips the types itself; this hook only resolves the two import styles.
const hook = `
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
const SRC = ${JSON.stringify(pathToFileURL(join(ROOT, "src")).href + "/")};
export async function resolve(spec, ctx, next) {
  let s = spec.startsWith("@/") ? SRC + spec.slice(2) : spec;
  if ((s.startsWith(".") || s.startsWith("file:")) && ctx.parentURL && !/\\.[cm]?[jt]sx?$/.test(s)) {
    const base = new URL(s, ctx.parentURL);
    for (const ext of [".ts", ".tsx", "/index.ts"]) {
      const u = new URL(base.href + ext);
      if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
    }
  }
  return next(s, ctx);
}`;
register(`data:text/javascript,${encodeURIComponent(hook)}`, import.meta.url);

const { rowIsDimText, rowIsMutedText, isGreyRgb } = await import(
  pathToFileURL(join(ROOT, "src/lib/pty-activity.ts")).href
);
const { styledRowText } = await import(pathToFileURL(join(ROOT, "src/lib/pty-reply.ts")).href);

const args = process.argv.slice(2);
const opt = (flag, dflt) => {
  const i = args.indexOf(flag);
  return i === -1 ? dflt : args[i + 1];
};
const VERBOSE = args.includes("--verbose");
const ENGINES = ["alacritty"];
const SCROLLBACK = 200; // PtyLiveStatus: USAGE_SCROLLBACK_ROWS

/** The corpus: every raw byte capture in the repo, at the grid it was recorded on. */
const CORPUS = [
  ["src/lib/tui-fixtures/auq-back-to-back.bytes", 200, 50],
  ["src/lib/tui-fixtures/auq-review-screen.bytes", 200, 50],
  ["tests/fixtures/composer-ghost-text-2.1.270.raw", 100, 24],
  ["tests/fixtures/composer-ghost-2.1.272-61x17.raw", 61, 17],
  ["tests/fixtures/pty-screens/composer-ghost-2.1.272-61x17-haiku-s841-direct.raw", 61, 17],
  ["tests/fixtures/pty-screens/composer-ghost-2.1.272-61x17-haiku-s841-tmux.raw", 61, 17],
  ["tests/fixtures/pty-screens/composer-typed-outside-2.1.272-61x17-haiku-s841.raw", 61, 17],
  ["src-tauri/tests/fixtures/pty-raw/cc-boot-classic-2.1.281.bin", 120, 50],
  ["src-tauri/tests/fixtures/pty-raw/cc-boot-fullscreen-2.1.281.bin", 120, 50],
];

/** Synthetic probes for what the captures may not exercise (written to a temp file per run). */
const E = "\x1b[";
const SYNTHETIC = {
  "synthetic: SGR attributes": [
    `${E}2mdim${E}22m ${E}1mbold${E}22m ${E}3mitalic${E}23m ${E}1;3mboth${E}0m ${E}2;1mdimbold${E}0m\r\n`,
    `${E}31mred${E}91mbright${E}38;5;245mgrey256${E}38;5;9mpal9${E}39m def\r\n`,
    `${E}38;2;153;153;153mrgb-grey${E}38;2;215;119;87m rgb-orange${E}0m\r\n`,
    `${E}38:2::10:20:30mcolon-rgb${E}0m ${E}38:5:200mcolon-256${E}0m\r\n`,
    `${E}1m${E}2mbold-then-dim${E}22mplain\r\n`,
  ].join(""),
  "synthetic: wide chars and emoji": [
    "a中bあc\r\n",
    "x\u{1F600}y\u{1F44D}\u{1F3FD}z\r\n",
    "✔️ ok ⏺ rec ● dot ✻ star\r\n",
    "é combining\r\n",
    `${"w".repeat(9)}中 wraps\r\n`, // the wide char lands on the last column of a 10-col probe? (cols 61)
  ].join(""),
  "synthetic: erase, insert, repeat, regions": [
    `abcdefghij${E}5D${E}2X|${E}K\r\n`,
    `0123456789${E}3G${E}2P${E}2@!\r\n`,
    `z${E}4b\r\n`,
    `${E}5;8r${E}8;1Hregion-bottom\n\n\n${E}r${E}10;1Hafter-region\r\n`,
    `${E}?1049hALT${E}?1049lback\r\n`,
  ].join(""),
};

function binPath() {
  const target = process.env.CARGO_TARGET_DIR || join(ROOT, "src-tauri/target");
  const exe = process.platform === "win32" ? "vt_parity_dump.exe" : "vt_parity_dump";
  const p = join(target, "debug/examples", exe);
  if (!existsSync(p)) {
    console.error(`missing ${p}\nbuild it: cargo build --manifest-path src-tauri/Cargo.toml --example vt_parity_dump`);
    process.exit(2);
  }
  return p;
}
const BIN = binPath();

function rustDump(_engine, file, cols, rows, resize) {
  const a = ["--cols", String(cols), "--rows", String(rows), "--scrollback", String(SCROLLBACK)];
  if (resize) a.push("--resize", `${resize[0]}x${resize[1]}`);
  a.push(file);
  return JSON.parse(execFileSync(BIN, a, { maxBuffer: 64 << 20 }).toString("utf8"));
}

async function xtermDump(bytes, cols, rows, resize) {
  const term = new headless.Terminal({ cols, rows, allowProposedApi: true, scrollback: SCROLLBACK });
  await new Promise((res) => term.write(bytes, res));
  if (resize) term.resize(resize[0], resize[1]);
  const buf = term.buffer.active;
  // xterm keeps the cells of a row past a narrower grid until the row is rewritten, and
  // translateToString reads them: counted here (`beyondCols`), clipped from the comparison.
  let beyondCols = 0;
  const rowOf = (r) => {
    const line = buf.getLine(r);
    const out = [];
    const trailing = line ? line.translateToString(true) !== line.translateToString(true).trimEnd() : false;
    if (!line) return { cells: out, trailing };
    if (line.translateToString(true).length > term.cols) beyondCols++;
    for (let x = 0; x < Math.min(line.length, term.cols); x++) {
      const c = line.getCell(x);
      if (!c) continue;
      const chars = c.getChars();
      const width = c.getWidth();
      const flags = (c.isDim() ? 1 : 0) | (c.isBold() ? 2 : 0) | (c.isItalic() ? 4 : 0);
      const fg = c.isFgRGB()
        ? `#${c.getFgColor().toString(16).padStart(6, "0")}`
        : c.isFgPalette()
          ? `p${c.getFgColor()}`
          : "d";
      if (width !== 0 && !chars.trim() && flags === 0) continue;
      out.push([x, chars, width, flags, fg]);
    }
    return { cells: out, trailing };
  };
  const scrollback = [];
  const viewport = [];
  let trailingRows = 0;
  for (let r = 0; r < buf.baseY; r++) {
    const { cells, trailing } = rowOf(r);
    scrollback.push(cells);
    if (trailing) trailingRows++;
  }
  for (let r = buf.baseY; r < buf.baseY + term.rows; r++) {
    const { cells, trailing } = rowOf(r);
    viewport.push(cells);
    if (trailing) trailingRows++;
  }
  const alt = buf.type === "alternate";
  // B411 stage 2a: the strings the parsers read today, for the screen model's `modelRows`.
  const texts = [];
  for (let r = 0; r < buf.baseY + term.rows; r++) texts.push((buf.getLine(r)?.translateToString(true) ?? "").trimEnd());
  term.dispose();
  return { engine: "xterm", cols: term.cols, rows: term.rows, alt, scrollback, viewport, texts, trailingRows, beyondCols };
}

/** Row text the way translateToString(true) builds it, minus trailing blanks. */
function rowText(cells) {
  let out = "";
  let col = 0;
  for (const [x, chars, width] of cells) {
    if (width === 0) continue;
    while (col < x) {
      out += " ";
      col++;
    }
    out += chars || " ";
    col += width;
  }
  return out.trimEnd();
}

const KINDS = ["text", "chars", "width", "dim", "bold", "italic", "fg", "blankStyle"];
const DERIVED = ["dimRow", "mutedRow", "styled", "modelText"];

function derive(cells) {
  const visible = cells.filter((c) => c[2] !== 0);
  const rowCells = visible
    .filter((c) => c[1].trim())
    .map(([, chars, , flags, fg]) => ({
      chars,
      dim: Boolean(flags & 1),
      muted: fg.startsWith("#") && isGreyRgb(parseInt(fg.slice(1), 16)),
    }));
  // styledRowText reads every cell of the row (blank ones included) up to the line length.
  const byX = new Map(visible.map((c) => [c[0], c]));
  const last = visible.length ? visible[visible.length - 1][0] : -1;
  const styled = [];
  for (let x = 0; x <= last; x++) {
    const c = byX.get(x);
    if (!c) {
      // a spacer column of a wide char is skipped by the parser; a missing cell is a plain blank
      if (cells.some((s) => s[0] === x && s[2] === 0)) continue;
      styled.push({ chars: " ", bold: false, italic: false });
    } else styled.push({ chars: c[1] || " ", bold: Boolean(c[3] & 2), italic: Boolean(c[3] & 4) });
  }
  return { dimRow: rowIsDimText(rowCells), mutedRow: rowIsMutedText(rowCells), styled: styledRowText(styled) };
}

function compareRow(a, b, tally, samples, where) {
  const ta = rowText(a);
  const tb = rowText(b);
  if (ta !== tb) {
    tally.text++;
    if (samples.length < 12) samples.push(`${where} text\n      xterm: ${JSON.stringify(ta)}\n      rust : ${JSON.stringify(tb)}`);
  }
  const span = Math.max(ta.length, tb.length);
  const ma = new Map(a.filter((c) => c[2] !== 0).map((c) => [c[0], c]));
  const mb = new Map(b.filter((c) => c[2] !== 0).map((c) => [c[0], c]));
  const xs = new Set([...ma.keys(), ...mb.keys()]);
  const seen = new Set();
  for (const x of xs) {
    const ca = ma.get(x);
    const cb = mb.get(x);
    const blankA = !ca || !ca[1].trim();
    const blankB = !cb || !cb[1].trim();
    const note = (kind, detail) => {
      tally[kind]++;
      const key = `${kind}`;
      if (!seen.has(key) && samples.length < 12) {
        seen.add(key);
        samples.push(`${where} col ${x} ${kind}: xterm ${detail[0]} rust ${detail[1]}`);
      }
    };
    if (blankA && blankB) {
      // a style on a blank cell inside the text matters to styledRowText's runs only
      const fa = ca ? ca[3] & 6 : 0;
      const fb = cb ? cb[3] & 6 : 0;
      if (fa !== fb && x < span) note("blankStyle", [fa, fb]);
      continue;
    }
    if (blankA !== blankB || ca[1] !== cb[1]) {
      note("chars", [JSON.stringify(ca?.[1] ?? ""), JSON.stringify(cb?.[1] ?? "")]);
      continue;
    }
    if (ca[2] !== cb[2]) note("width", [ca[2], cb[2]]);
    if ((ca[3] & 1) !== (cb[3] & 1)) note("dim", [ca[3] & 1, cb[3] & 1]);
    if ((ca[3] & 2) !== (cb[3] & 2)) note("bold", [ca[3] & 2, cb[3] & 2]);
    if ((ca[3] & 4) !== (cb[3] & 4)) note("italic", [ca[3] & 4, cb[3] & 4]);
    if (ca[4] !== cb[4]) note("fg", [ca[4], cb[4]]);
  }
  const da = derive(a);
  const db = derive(b);
  for (const k of DERIVED) {
    if (da[k] !== db[k]) {
      tally[k]++;
      if (samples.length < 12) samples.push(`${where} ${k}: xterm ${JSON.stringify(da[k])} rust ${JSON.stringify(db[k])}`);
    }
  }
}

function compare(x, r) {
  const tally = Object.fromEntries([...KINDS, ...DERIVED].map((k) => [k, 0]));
  const samples = [];
  const geom = x.cols === r.cols && x.rows === r.rows && x.alt === r.alt;
  if (!geom) samples.push(`geometry: xterm ${x.cols}x${x.rows} alt=${x.alt} rust ${r.cols}x${r.rows} alt=${r.alt}`);
  x.viewport.forEach((row, i) => compareRow(row, r.viewport[i] ?? [], tally, samples, `vp${i}`));
  // scrollback aligned from the bottom (the rows directly above the viewport first)
  const n = Math.min(x.scrollback.length, r.scrollback.length);
  for (let k = 1; k <= n; k++) {
    compareRow(x.scrollback[x.scrollback.length - k], r.scrollback[r.scrollback.length - k], tally, samples, `sb-${k}`);
  }
  // B411 stage 2a: the app's screen model rows (scrollback + screen) against xterm's
  // translateToString(true), aligned from the bottom.
  if (r.modelRows) {
    const m = Math.min(x.texts.length, r.modelRows.length);
    for (let k = 1; k <= m; k++) {
      const a = x.texts[x.texts.length - k];
      const b = r.modelRows[r.modelRows.length - k];
      if (a !== b) {
        tally.modelText++;
        if (samples.length < 12) samples.push(`row -${k} modelText
      xterm: ${JSON.stringify(a)}
      model: ${JSON.stringify(b)}`);
      }
    }
  }
  const sbLen = [x.scrollback.length, r.scrollback.length];
  // An all-blank row difference in scrollback length is noise; a non-blank one is real.
  const extra = (rows, from) => rows.slice(0, rows.length - from).filter((c) => rowText(c) !== "").length;
  const sbExtra = [extra(x.scrollback, n), extra(r.scrollback, n)];
  const diffs = Object.values(tally).reduce((s, v) => s + v, 0);
  return { tally, samples, geom, sbLen, sbExtra, equal: geom && diffs === 0 && sbExtra[0] === 0 && sbExtra[1] === 0 };
}

const { mkdtempSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const tmp = mkdtempSync(join(tmpdir(), "vt-parity-"));

const cases = [];
for (const [rel, cols, rows] of CORPUS) {
  const file = join(ROOT, rel);
  cases.push({ name: rel.split("/").pop(), file, cols, rows });
  // the emulator's own resize semantics: everything fed, then the grid shrinks (no CC redraw)
  cases.push({ name: `${rel.split("/").pop()} +resize`, file, cols, rows, resize: [Math.round(cols * 0.7), rows - 5] });
}
for (const [name, text] of Object.entries(SYNTHETIC)) {
  const file = join(tmp, `${name.replace(/[^a-z]+/gi, "-")}.bin`);
  writeFileSync(file, Buffer.from(text, "utf8"));
  cases.push({ name, file, cols: 61, rows: 10 });
}

const results = [];
for (const c of cases) {
  const bytes = readFileSync(c.file);
  const x = await xtermDump(new Uint8Array(bytes), c.cols, c.rows, c.resize);
  for (const engine of ENGINES) {
    const r = rustDump(engine, c.file, c.cols, c.rows, c.resize);
    const cmp = compare(x, r);
    results.push({
      case: c.name,
      engine,
      bytes: bytes.length,
      xtermTrailingSpaceRows: x.trailingRows,
      xtermBeyondCols: x.beyondCols,
      ...cmp,
    });
  }
}

const cols = ["case", "engine", ...KINDS, ...DERIVED, "sb x/r", "xterm>cols", "verdict"];
console.log(cols.join(" | "));
for (const r of results) {
  const t = r.tally;
  console.log(
    [
      r.case,
      r.engine,
      ...KINDS.map((k) => t[k]),
      ...DERIVED.map((k) => t[k]),
      `${r.sbLen[0]}/${r.sbLen[1]}${r.sbExtra[0] || r.sbExtra[1] ? ` (+${r.sbExtra[0]}/+${r.sbExtra[1]} non-blank)` : ""}`,
      r.xtermBeyondCols,
      r.equal ? "EQUAL" : "DIFF",
    ].join(" | "),
  );
  if (VERBOSE || !r.equal) for (const s of r.samples) console.log(`    ${s}`);
}
const out = opt("--json");
if (out) writeFileSync(out, JSON.stringify(results, null, 1));
if (results.some((r) => !r.equal && !r.case.includes("+resize") && !r.case.startsWith("synthetic"))) process.exitCode = 1;
