#!/usr/bin/env node
// B411 stage 2b: writes the Rust screen model's frames for every raw capture of the parity corpus
// (`scripts/vt-parity.mjs`) to `tests/fixtures/screen-frames/<capture>.frames.json`, for the
// differential test `src/lib/__tests__/screen-read.b411.test.ts` (the same bytes through
// @xterm/headless and through these frames must give the parsers the same screen).
//
// Build the dump once (dev profile):
//   cargo build --manifest-path src-tauri/Cargo.toml --example vt_parity_dump
// Then: node scripts/screen-frame-fixtures.mjs
// Each fixture: { source, cols, rows, chunk, resizes?, frames: [{ at, sync, frame }] } - a frame
// built after every CHUNK bytes fed (only the ones the model sends), `at` = the bytes fed so far.
// B411 part 2a: a capture with a `<name>.resizes.json` beside it ([{ at, cols, rows }], written by
// scripts/synth-screen-captures.mjs) is resized at those byte offsets; the fixture keeps them, and
// both the differential test and the Rust test `committed_frame_fixtures_still_match_the_model`
// replay them.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "tests/fixtures/screen-frames");
/** Small enough for several screens per capture, as the PTY reader's reads come in. */
const CHUNK = 512;

export const CORPUS = [
  ["src/lib/tui-fixtures/auq-back-to-back.bytes", 200, 50],
  ["src/lib/tui-fixtures/auq-review-screen.bytes", 200, 50],
  ["tests/fixtures/composer-ghost-text-2.1.270.raw", 100, 24],
  ["tests/fixtures/composer-ghost-2.1.272-61x17.raw", 61, 17],
  ["tests/fixtures/pty-screens/composer-ghost-2.1.272-61x17-haiku-s841-direct.raw", 61, 17],
  ["tests/fixtures/pty-screens/composer-ghost-2.1.272-61x17-haiku-s841-tmux.raw", 61, 17],
  ["tests/fixtures/pty-screens/composer-typed-outside-2.1.272-61x17-haiku-s841.raw", 61, 17],
  ["src-tauri/tests/fixtures/pty-raw/cc-boot-classic-2.1.281.bin", 120, 50],
  ["src-tauri/tests/fixtures/pty-raw/cc-boot-fullscreen-2.1.281.bin", 120, 50],
  // B411 part 2a: synthesised (scripts/synth-screen-captures.mjs) - scrollback past 200 rows, the
  // alt screen and back, a resize mid-stream.
  ["tests/fixtures/pty-screens/synth-scrollback-classic.raw", 120, 50],
  ["tests/fixtures/pty-screens/synth-alt-switch.raw", 120, 50],
  ["tests/fixtures/pty-screens/synth-resize.raw", 120, 50],
  // B445: REAL resizes while Claude Code 2.1.316 streams (Windows, LC_SCREEN_MODEL read / shadow;
  // home path anonymised to C:\opt\mock\qa). The sidecar's `at` is the byte offset before the
  // `pty_resize` call, `atAfterCall` the one after it returned: the bytes between are the redraw for
  // the new size. Replayed at `at`, the order pty_resize keeps since B445 (the grids first).
  ["tests/fixtures/pty-screens/real-resize-read-cc2.1.316-win.raw", 200, 50],
  ["tests/fixtures/pty-screens/real-resize-shadow-cc2.1.316-win.raw", 200, 50],
];

const target = process.env.CARGO_TARGET_DIR || join(ROOT, "src-tauri/target");
const bin = join(target, "debug/examples", process.platform === "win32" ? "vt_parity_dump.exe" : "vt_parity_dump");
if (!existsSync(bin)) {
  console.error(`missing ${bin}\nbuild it: cargo build --manifest-path src-tauri/Cargo.toml --example vt_parity_dump`);
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });
for (const [rel, cols, rows] of CORPUS) {
  const sidecar = join(ROOT, rel.replace(/\.[^.]+$/, ".resizes.json"));
  const resizes = existsSync(sidecar) ? JSON.parse(readFileSync(sidecar, "utf8")) : null;
  const args = ["--cols", String(cols), "--rows", String(rows), "--frames", String(CHUNK)];
  for (const r of resizes ?? []) args.push("--resize-at", `${r.at}:${r.cols}x${r.rows}`);
  args.push(join(ROOT, rel));
  const dump = JSON.parse(execFileSync(bin, args, { maxBuffer: 64 << 20 }).toString("utf8"));
  const name = rel.split("/").pop().replace(/\.[^.]+$/, "");
  const out = { source: rel, cols, rows, chunk: CHUNK, ...(resizes ? { resizes } : {}), frames: dump.frames };
  const file = join(OUT, `${name}.frames.json`);
  writeFileSync(file, JSON.stringify(out) + "\n");
  console.log(`${name}: ${dump.frames.length} frames`);
}
