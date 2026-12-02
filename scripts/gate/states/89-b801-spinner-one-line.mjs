// Gate state B801 (his report 2.12 evening: "the chat jumped a bit up and down every fraction of a
// second"; measured by qa-run C54 on Claude Code 2.1.334): while Claude Code thinks it swaps its
// spinner's parenthesis between a long and a short text several times a second - "(3s · ↓ 50 tokens ·
// thought for 2s)" and "(4s · ↓ 236 tokens · thinking)", the texts the measurement saw. In a narrow pane
// the long one wrapped: the row grew a line and lost it (24 <-> 36 px) and the conversation above it
// jumped with every swap. The row is one line of one height whatever its text. Light Windows, narrow.
//
// And the rows under the spinner that come and go with each quick tool call (C54 measured the folded
// tool row with its command for 0.1-0.7 s per call): the row grows at once and keeps its height while
// the calls go on, giving it back once, HELD_HEIGHT_MS (1.5 s) after the work settles.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream } from "../harness.mjs";

const LONG = ["", "✻ Mulling… (3s · ↓ 50 tokens · thought for 2s)", ""];
const SHORT = ["", "✻ Mulling… (4s · ↓ 236 tokens · thinking)", ""];
const screen = (p, rows) =>
  p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
const height = (p) =>
  p.evaluate(() => {
    const row = document.querySelector("[data-testid='spinner-row']");
    return row ? Math.round(row.getBoundingClientRect().height) : 0;
  });

await step("89-b801-spinner-one-line-light", {
  theme: "light",
  platform: "win",
  width: 520,
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    const seen = [];
    for (let i = 0; i < 8; i++) {
      await screen(p, i % 2 ? SHORT : LONG);
      await p.waitForTimeout(180);
      seen.push(await height(p));
    }
    const heights = [...new Set(seen)];
    console.log(`    b801 spinner: heights ${JSON.stringify(heights)} over ${seen.length} swaps`);
    if (heights.includes(0)) throw new Error("b801: no spinner row in some frames");
    if (heights.length !== 1) throw new Error(`b801: the spinner row changed height with its text: ${JSON.stringify(heights)}`);
  },
});

const WORK = ["", "● Running 1 shell command…", "  ⎿  $ ls -la", "", "✻ Mulling… (4s · ↓ 20 tokens)", ""];
const PLAIN = ["", "✻ Mulling… (5s · ↓ 40 tokens)", ""];

await step("89-b801-spinner-held-height-dark", {
  theme: "dark",
  width: 1200,
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    await screen(p, PLAIN);
    await p.waitForTimeout(300);
    const seen = [];
    // six quick calls, a work frame and a plain one 250 ms each
    for (let i = 0; i < 12; i++) {
      await screen(p, i % 2 ? PLAIN : WORK);
      await p.waitForTimeout(250);
      seen.push(await height(p));
    }
    const grown = Math.max(...seen);
    const dropped = seen.slice(seen.indexOf(grown)).filter((h) => h < grown);
    await p.waitForTimeout(2200);
    const settled = await height(p);
    console.log(`    b801 held: ${JSON.stringify(seen)}, after 2.2 s quiet ${settled}`);
    if (grown <= seen[0] - 1 || grown < 30) throw new Error(`b801: the work rows never showed (${JSON.stringify(seen)})`);
    if (dropped.length) throw new Error(`b801: the row shrank between quick calls: ${JSON.stringify(seen)}`);
    if (settled >= grown) throw new Error(`b801: the row kept its height after the work settled (${settled} of ${grown})`);
  },
});
