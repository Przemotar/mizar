#!/usr/bin/env node
// Replay REAL pty bytes through the SAME terminal emulator the launcher runs in its webview, and
// print the hidden vt100 screen together with the verdicts the launcher computes from it:
//   - the per-row dim verdict (`rowIsDimText`),
//   - the composer verdict (`composerContent`: typed vs suggestion),
//   - the cell-level dump of the composer rows (char + dim + fg), which is the evidence a plain
//     screen fixture cannot carry.
//
// This is the measurement instrument for any "the pane read the screen wrong" report: a fixture
// green proves only that the parser agrees with a recorded string, never that a real screen looks
// the way the recording says. Capture the bytes from a real session with, e.g.,
//   tmux -L <socket> pipe-pane -o -t <pane> 'cat >> capture.bin'
//
// Usage: node scripts/pty-replay.mjs <capture.bin|capture.jsonl> [--cols 61] [--rows 17]
//   .jsonl input = one {"t":<seconds>,"b64":"<chunk>"} per line; the screen is printed per --every
//   seconds. .bin input = raw bytes, one final screen.
import { readFileSync } from "node:fs";
import headless from "@xterm/headless";
import { composerContent, rowIsDimText, findComposerBlock } from "../src/lib/pty-activity.ts";

const args = process.argv.slice(2);
const file = args[0];
const num = (flag, dflt) => {
  const i = args.indexOf(flag);
  return i === -1 ? dflt : Number(args[i + 1]);
};
const cols = num("--cols", 61);
const rows = num("--rows", 17);
const every = num("--every", 1);

const { Terminal } = headless;
const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 2000 });

function screen() {
  const buf = term.buffer.active;
  const lines = [];
  const dim = [];
  const cellRows = [];
  const cellBuf = buf.getNullCell();
  for (let r = buf.baseY; r < buf.baseY + term.rows; r++) {
    const line = buf.getLine(r);
    const text = line?.translateToString(true) ?? "";
    lines.push(text);
    const cells = [];
    if (line && text !== "") {
      for (let x = 0; x < line.length; x++) {
        const cell = line.getCell(x, cellBuf);
        const chars = cell?.getChars() ?? "";
        if (!chars || !chars.trim()) continue;
        cells.push({
          chars,
          dim: Boolean(cell?.isDim()),
          fg: cell?.getFgColor?.() ?? -1,
          italic: Boolean(cell?.isItalic?.()),
        });
      }
    }
    cellRows.push(cells);
    dim.push(rowIsDimText(cells));
  }
  return { lines, dim, cellRows };
}

function dump(label) {
  const { lines, dim, cellRows } = screen();
  const block = findComposerBlock(lines);
  const verdict = composerContent(lines, dim);
  console.log(`=== ${label} ===`);
  lines.forEach((l, i) => console.log(`${String(i).padStart(2)}${dim[i] ? "*" : " "}|${l}`));
  console.log(
    `composer block: ${block ? `row ${block.row} rows ${block.rows} text ${JSON.stringify(block.text)}` : "none"}`,
  );
  console.log(
    `verdict: typed=${JSON.stringify(verdict.typed)} suggestion=${JSON.stringify(verdict.suggestion)}`,
  );
  if (block) {
    for (let i = block.row; i < block.row + block.rows; i++) {
      const cells = cellRows[i]
        .map((c) => `${c.chars}${c.dim ? "/DIM" : ""}${c.italic ? "/IT" : ""}:fg${c.fg}`)
        .join(" ");
      console.log(`cells[${i}]: ${cells}`);
    }
  }
  console.log("");
}

const drain = () => new Promise((r) => term.write("", r));

if (file.endsWith(".jsonl")) {
  const chunks = readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  let next = 0;
  for (const c of chunks) {
    term.write(Buffer.from(c.b64, "base64"));
    if (c.t >= next) {
      await drain(); // xterm's write is async; drain it before reading the screen
      dump(`t=${c.t.toFixed(1)}s`);
      next = Math.ceil(c.t / every) * every + every;
    }
  }
  await drain();
  dump(`t=${chunks.length ? chunks[chunks.length - 1].t.toFixed(1) : 0}s (final)`);
} else {
  term.write(readFileSync(file));
  await drain();
  dump(`${file} (final screen, ${cols}x${rows})`);
}
