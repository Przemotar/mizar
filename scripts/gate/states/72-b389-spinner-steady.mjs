// Gate state: B389 (report 2026-10-29-0028: "a line appears and disappears, so the whole session
// window jumps"). The screens are Claude Code 2.1.316's own, MEASURED a frame every ~110 ms through
// one turn (`src/lib/tui-fixtures/b389-turn-frames-2.1.316.jsonl`): the bare spinner of the first
// seconds, whose glyph cycles `· ✢ * ✶ ✻ ✽`, then a Bash call with its `⎿  Running…` row. The turn
// is armed by the screen alone (no send), as for a message typed in the terminal or a queued one.
// While Claude Code works the pane keeps ONE spinner row of ONE height: before the fix the `·` / `*`
// frames read as "no status" (the row left and came back) and the tool row added a "Running" line
// above the spinner. Dark Mac wide, light Windows narrow.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";

const FIXTURE = fileURLToPath(new URL("../../../src/lib/tui-fixtures/b389-turn-frames-2.1.316.jsonl", import.meta.url));
const busy = (lines) => lines.some((l) => /^\S\s+\p{Lu}\p{L}+…/u.test(l));
// the first ~8 s: bare spinner frames, then the first command running (and its timer appearing)
const FRAMES = readFileSync(FIXTURE, "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l))
  .filter((f) => f.t <= 8000 && busy(f.lines));

const screen = (p, rows) =>
  p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
const read = (p) =>
  p.evaluate(() => {
    const rows = [...document.querySelectorAll("[data-testid='spinner-presence']:not([data-leaving])")];
    const row = document.querySelector("[data-testid='spinner-row']");
    return { rows: rows.length, h: row ? Math.round(row.getBoundingClientRect().height) : 0, text: row?.textContent?.slice(0, 60) ?? "" };
  });

for (const [theme, platform, width] of [["dark", "mac", 1440], ["light", "win", 760]]) {
  await step(`389-spinner-steady-${theme}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      if (FRAMES.length < 30) throw new Error(`b389: the fixture gave ${FRAMES.length} busy frames`);
      const seen = [];
      for (const [i, f] of FRAMES.entries()) {
        await screen(p, f.lines);
        await p.waitForTimeout(130);
        if (i >= 2) seen.push(await read(p));
      }
      const gone = seen.filter((s) => s.rows !== 1);
      const heights = [...new Set(seen.map((s) => s.h))];
      console.log(`    b389 ${theme}: ${seen.length} frames, heights ${JSON.stringify(heights)}, row missing in ${gone.length}`);
      if (gone.length) throw new Error(`b389: the spinner row left in ${gone.length} of ${seen.length} frames (${JSON.stringify(gone[0])})`);
      if (heights.length !== 1) throw new Error(`b389: the spinner row changed height while Claude Code worked: ${JSON.stringify(heights)}`);
      await settle(p, 200);
    },
  });
}
