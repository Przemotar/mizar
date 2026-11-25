// B445: a resize while Claude Code streams left the pane garbled until the next resize. The PTY
// changed size first, so the redraw for the new size (`ESC[2J`, then rows placed with relative
// moves) reached a grid that still had the old size. `pty_resize` now resizes every grid first
// (src-tauri/src/pty.rs `resize_in_order`). This replays the REAL capture (Claude Code 2.1.316,
// Windows) through @xterm/headless both ways: the grid resized at the sidecar's `at` (before the
// call: the order kept since B445) and at `atAfterCall` (after the call returned: the redraw parsed
// on the old grid, the order before B445).

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "../../..");
const NAME = "tests/fixtures/pty-screens/real-resize-read-cc2.1.316-win";

interface Resize {
  at: number;
  atAfterCall: number;
  cols: number;
  rows: number;
  phase: string;
}

/** The screen rows (U+0020 trimmed) after each resize's window and at the end, by phase. */
async function replay(key: "at" | "atAfterCall"): Promise<Record<string, string[]>> {
  const raw = new Uint8Array(readFileSync(resolve(ROOT, `${NAME}.raw`)));
  const resizes = JSON.parse(readFileSync(resolve(ROOT, `${NAME}.resizes.json`), "utf8")) as Resize[];
  const { default: pkg } = await import("@xterm/headless");
  const term = new pkg.Terminal({ cols: 200, rows: 50, allowProposedApi: true, scrollback: 200 });
  let fed = 0;
  const feedTo = async (to: number) => {
    await new Promise<void>((res) => term.write(raw.subarray(fed, to), res));
    fed = to;
  };
  const screen = () => {
    const buf = term.buffer.active;
    return Array.from({ length: term.rows }, (_, r) => (buf.getLine(buf.baseY + r)?.translateToString(true) ?? "").replace(/ +$/, ""));
  };
  const out: Record<string, string[]> = {};
  for (let i = 0; i < resizes.length; i++) {
    const r = resizes[i];
    await feedTo(r[key]);
    term.resize(r.cols, r.rows);
    await feedTo(Math.max(fed, resizes[i + 1]?.at ?? raw.length));
    out[r.phase] = screen();
  }
  await feedTo(raw.length);
  out.end = screen();
  term.dispose();
  return out;
}

describe("B445: the grid takes the new size before Claude Code's redraw for it", () => {
  it("the real capture: clean in the new order, the live garble in the old one", async () => {
    const now = await replay("at");
    const before = await replay("atAfterCall");
    // The live symptom (B411 run): the banner's tail and stray glyphs inside the streamed rows.
    expect(before["busy-grow2"][0]).toBe("▝▜Line█52: Cabbage.5 · Claude Ultra");
    expect(now["busy-grow2"][0]).toBe("  Line 52: Cabbage");
    expect(now["busy-grow2"].join("\n")).not.toMatch(/Line\S\d+:\S/);
    // At the end (quiet, 200x50): the composer intact - rule, prompt, rule, footer.
    const tail = now.end.slice(-4);
    expect(tail[0]).toMatch(/^─{100,}$/);
    expect(tail[1]).toMatch(/^❯/);
    expect(tail[2]).toMatch(/^─{100,}$/);
    expect(tail[3]).toContain("? for shortcuts");
    // The old order's end screen is the broken composer the owner saw.
    expect(before.end.some((l) => /─⏸ manual mode/.test(l))).toBe(true);
  });
});
