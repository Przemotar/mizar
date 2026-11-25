// B411 stage 2b: what the parsers cost on the main thread per source, on the same captures.
//   npx vitest bench --run src/lib/__tests__/screen-read.b411.bench.ts
// - scan: one full poll scan (`screenVerdicts`: the poll's reads + every parser) on the hidden
//   xterm vs on the frame adapter, cold (every row new, as after a full repaint) and warm (rows
//   unchanged since the last scan, decoded once).
// - feed: what keeps the source current on the main thread: the hidden xterm parsing every byte of
//   the capture vs the store applying the model's frames for the same bytes.

import { bench, describe } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import headless from "@xterm/headless";
import { ScreenFrameStore } from "../screen-frames";
import { frameScreenSource, type ScreenSource } from "../screen-buffer";
import type { ScreenFrame } from "../screen-shadow";
import { screenVerdicts } from "./screen-verdicts.fixture";

const ROOT = resolve(__dirname, "../../..");

interface FrameFixture {
  source: string;
  cols: number;
  rows: number;
  frames: { at: number; frame: ScreenFrame }[];
}

function load(name: string) {
  const fx = JSON.parse(readFileSync(resolve(ROOT, "tests/fixtures/screen-frames", `${name}.frames.json`), "utf8")) as FrameFixture;
  const raw = new Uint8Array(readFileSync(resolve(ROOT, fx.source)));
  const store = new ScreenFrameStore();
  for (const { frame } of fx.frames) store.apply(frame);
  // The final screen as one full frame (a fresh copy of every row on each apply).
  const full = (): ScreenFrame => ({
    seq: 1,
    full: true,
    cols: store.cols,
    rows: store.height,
    history: store.history,
    alt: store.alt,
    cursor: [0, 0],
    shift: 0,
    lines: store.rows.map((r, i) => ({ i, text: r.text, runs: [...r.runs], ...(r.cells ? { cells: r.cells.map((c) => [...c] as [number, number, string]) } : {}) })),
  });
  const term = new headless.Terminal({ cols: fx.cols, rows: fx.rows, allowProposedApi: true, scrollback: 200 });
  term.write(raw);
  return { fx, raw, store, full, term: term as unknown as ScreenSource & { write(d: Uint8Array, cb?: () => void): void } };
}

for (const name of ["auq-back-to-back", "composer-ghost-2.1.272-61x17-haiku-s841-tmux"]) {
  const c = load(name);
  // Let xterm parse what was written before the scan benches read it.
  const ready = new Promise<void>((res) => c.term.write(new Uint8Array(0), res));
  const cold = new ScreenFrameStore();
  const coldSrc = frameScreenSource(cold);
  const warmSrc = frameScreenSource(c.store);

  describe(`scan ${name} (${c.fx.cols}x${c.fx.rows})`, () => {
    bench("hidden xterm", async () => {
      await ready;
      screenVerdicts(c.term);
    });
    bench("frames, cold rows", () => {
      cold.apply(c.full());
      screenVerdicts(coldSrc);
    });
    bench("frames, warm rows", () => {
      screenVerdicts(warmSrc);
    });
  });

  describe(`feed ${name} (${c.raw.length} bytes, ${c.fx.frames.length} frames)`, () => {
    bench("hidden xterm parses the bytes", async () => {
      const t = new headless.Terminal({ cols: c.fx.cols, rows: c.fx.rows, allowProposedApi: true, scrollback: 200 });
      await new Promise<void>((res) => t.write(c.raw, res));
      t.dispose();
    });
    bench("store applies the frames", () => {
      const s = new ScreenFrameStore();
      for (const { frame } of c.fx.frames) s.apply(frame);
    });
  });
}
