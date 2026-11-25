// Gate state: B394 (seen in the B390 gate shot, 2026-11-01). Claude Code writes the turn's last
// record before its Stop hooks run; while "✽ Gusting… (running Stop hook · Ns · …)" ticks, the pane
// header must read "working", not "your turn". Measured shape (2.1.316): the hook phase comes before
// the clock. The transcript's turn ends, then the screen shows the hook phase ticking for 4 s.
// Dark Windows wide, light Mac narrow.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";

const RULE = "─".repeat(100);
const frame = (s) => [
  "● Done: the tests pass.",
  "",
  `✽ Gusting… (running Stop hook · ${s}s · ↓ 1.1k tokens)`,
  "",
  RULE,
  "❯ ",
  RULE,
  "  ⏵⏵ bypass permissions on (shift+tab to cycle)",
];

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 760]]) {
  await step(`84-b394-stop-hook-working-${theme}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await settle(p, 300);
      const seen = [];
      for (let k = 0; k < 5; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + frame(20 + k).join("\r\n")]);
        await settle(p, 1000);
        seen.push(await p.evaluate(() => document.querySelector("[data-testid='pane-signal']")?.getAttribute("data-kind") ?? null));
      }
      console.log(`    b394 ${theme}: ${JSON.stringify(seen)}`);
      // the first frame alone has not ticked yet; from the second one the clock moves
      if (seen.slice(2).some((k) => k !== "working")) throw new Error(`b394: the header does not read working while the Stop hook runs: ${JSON.stringify(seen)}`);
    },
  });
}
