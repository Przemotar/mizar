#!/usr/bin/env node
// B411 part 2a: SYNTHESISED raw PTY captures for the screen model's differential test, for what no
// real capture in the repo reaches: more than 200 rows of scrollback (the model's shift path), the
// alt screen and back, and a pane resized mid-stream. No real Claude Code session of that length is
// committed (a real one carries the owner's paths and names), so each capture is a real Claude
// Code 2.1.281 boot (`src-tauri/tests/fixtures/pty-raw/`) followed by turns drawn the way Claude
// Code's classic renderer draws them (the composer erased from the row above the prompt, the
// reply printed, the composer redrawn; SGR styles, RGB greys, wide chars, combining marks, the
// no-break space after the prompt glyph, wrapped long rows, synchronized updates, a spinner row
// rewritten in place, a cursor-position query). Mock names and paths only.
//
//   node scripts/synth-screen-captures.mjs
// writes tests/fixtures/pty-screens/synth-*.raw (+ synth-resize.resizes.json: the byte offsets at
// which the pane is resized, read by scripts/screen-frame-fixtures.mjs). Deterministic.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "tests/fixtures/pty-screens");
const E = "\x1b[";
const enc = (s) => Buffer.from(s, "utf8");
const boot = (name) => readFileSync(join(ROOT, "src-tauri/tests/fixtures/pty-raw", name));

const grey = (s) => `${E}38;2;153;153;153m${s}${E}39m`;
const sep = (cols) => `${E}38;2;136;136;136m${"─".repeat(cols)}${E}39m`;

/** The composer as the classic renderer leaves it: the cursor parked after `❯\u00a0`. */
function composer(cols) {
  return (
    `${sep(cols)}\r\n❯\u00a0\r\n${sep(cols)}\r\n` +
    `${E}3G${E}38;2;255;107;128m⏵⏵ accept edits on${E}39m${grey(" (shift+tab to cycle)")}\r\n` +
    `${E}2C${E}3A`
  );
}

/** One turn: erase the composer (from the row above the prompt), the reply, the composer again. */
function turn(k, cols) {
  const names = ["alpha", "beta", "gamma"];
  const who = names[k % 3];
  let s = `\r${E}1A${E}J`;
  s += `${E}48;2;55;55;55m❯ ${who}: show the notes in /mock/${who}-${k}${E}49m\r\n\r\n`;
  // A spinner row rewritten in place, inside a synchronized update every other turn.
  for (let t = 0; t < 3; t++) {
    const body = `${E}38;2;215;119;87m✻${E}39m Working… ${grey(`(${t + 1}s · esc to interrupt)`)}`;
    s += k % 2 ? `${E}?2026h\r${E}2K${body}${E}?2026l` : `\r${E}2K${body}`;
  }
  s += `\r${E}2K`;
  if (k % 5 === 0) s += `${E}6n`;
  s += `${E}38;2;255;255;255m⏺${E}39m Reading ${E}1m/mock/${who}-${k}/notes.md${E}22m\r\n`;
  s += `  ${E}2m⎿  Read ${12 + k} lines (ctrl+o to expand)${E}22m\r\n\r\n`;
  s += `⏺ The notes for ${E}3m${who}-${k}${E}23m:\r\n`;
  for (let i = 0; i < 6; i++) {
    const wide = i % 3 === 0 ? " 日本語の注記" : "";
    const mark = i % 3 === 1 ? " cafe\u0301 nai\u0308ve" : "";
    s += `  - item ${i}: ${E}1mstep ${k}.${i}${E}22m${wide}${mark} ${grey(`(${(k * 7 + i) % 60}s)`)}\r\n`;
  }
  // A row longer than the grid: it wraps (and re-wraps on a resize).
  s += `  ${"alpha beta gamma ".repeat(8 + (k % 4))}end-${k}\r\n`;
  s += `  ${E}38;5;245mfootnote ${k}${E}39m ${E}7m inverse ${E}27m\r\n\r\n`;
  s += composer(cols);
  return s;
}

/** A full-screen view on the alt screen, drawn row by row at absolute positions. */
function altScreen(cols, rows, tag) {
  let s = `${E}?1049h${E}H${E}2J`;
  s += `${E}1;1H${E}1m Background tasks · ${tag}${E}22m`;
  s += `${E}2;1H${sep(cols)}`;
  for (let r = 3; r < rows - 2; r++) {
    const sel = r === 4;
    const label = `task ${r - 2}: /mock/gamma/job-${r} ${r % 4 === 0 ? "日本" : ""}`;
    s += `${E}${r};1H${sel ? `${E}38;2;177;185;249m❯ ${label}${E}39m` : `  ${grey(label)}`}`;
  }
  s += `${E}${rows - 1};1H${sep(cols)}`;
  s += `${E}${rows};1H${grey("↑/↓ to select · Enter to view · Esc to close")}`;
  // A redraw of two rows (the selection moved).
  s += `${E}4;1H${E}2K  ${grey("task 2: /mock/gamma/job-4 日本")}${E}5;1H${E}2K${E}38;2;177;185;249m❯ task 3: /mock/gamma/job-5${E}39m`;
  return s;
}

function write(name, parts) {
  const buf = Buffer.concat(parts.map((p) => (typeof p === "string" ? enc(p) : p)));
  writeFileSync(join(OUT, name), buf);
  return buf;
}

// 1. More than 200 rows of scrollback on the normal screen (classic renderer, 120x50).
{
  const parts = [boot("cc-boot-classic-2.1.281.bin")];
  for (let k = 0; k < 26; k++) parts.push(turn(k, 120));
  const b = write("synth-scrollback-classic.raw", parts);
  console.log(`synth-scrollback-classic.raw: ${b.length} bytes`);
}

// 2. Normal -> alt -> normal, twice; the second alt screen is Claude Code's own fullscreen boot.
{
  const parts = [boot("cc-boot-classic-2.1.281.bin")];
  for (let k = 0; k < 8; k++) parts.push(turn(k, 120));
  parts.push(altScreen(120, 50, "alpha"), `${E}?1049l`);
  for (let k = 8; k < 12; k++) parts.push(turn(k, 120));
  parts.push(boot("cc-boot-fullscreen-2.1.281.bin"), `${E}?1049l`);
  for (let k = 12; k < 15; k++) parts.push(turn(k, 120));
  const b = write("synth-alt-switch.raw", parts);
  console.log(`synth-alt-switch.raw: ${b.length} bytes`);
}

// 3. Resized mid-stream: 120x50 -> 80x24 (normal screen, a full scrollback reflows) -> 100x30 on
//    the alt screen -> back to normal -> 120x50.
{
  const parts = [boot("cc-boot-classic-2.1.281.bin")];
  const resizes = [];
  const at = () => parts.reduce((n, p) => n + (typeof p === "string" ? enc(p).length : p.length), 0);
  for (let k = 0; k < 16; k++) parts.push(turn(k, 120));
  resizes.push({ at: at(), cols: 80, rows: 24 });
  for (let k = 16; k < 20; k++) parts.push(turn(k, 80));
  parts.push(altScreen(80, 24, "beta"));
  resizes.push({ at: at(), cols: 100, rows: 30 });
  parts.push(altScreen(100, 30, "gamma"), `${E}?1049l`);
  for (let k = 20; k < 23; k++) parts.push(turn(k, 100));
  resizes.push({ at: at(), cols: 120, rows: 50 });
  for (let k = 23; k < 26; k++) parts.push(turn(k, 120));
  const b = write("synth-resize.raw", parts);
  writeFileSync(join(OUT, "synth-resize.resizes.json"), JSON.stringify(resizes) + "\n");
  console.log(`synth-resize.raw: ${b.length} bytes, resizes ${JSON.stringify(resizes)}`);
}
