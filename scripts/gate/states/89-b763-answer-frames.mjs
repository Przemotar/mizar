// Gate state B763 (his report 1.12: confirming an answer on a question card "also blinked oddly"):
// a pane with Claude Code's question card, a click on an answer, then Claude Code's screen moving on,
// recorded every animation frame. Measured: frames with neither the card nor the composer (a gap),
// and how far the conversation's last line moves between two frames (a jump).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";

const SINGLE_Q = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "auq-single-2.1.295.txt"), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n").join("\r\n");
const screenOf = (p, text) => p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + text]);

await step("89-b763-answer-frames-dark", {
  theme: "dark",
  width: 1400,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    for (let k = 0; k < 3; k++) {
      await screenOf(p, SINGLE_Q);
      await p.waitForTimeout(400);
    }
    await p.waitForSelector("[data-testid='pty-auq-option']", { timeout: 8000 });
    await settle(p, 500);
    await p.evaluate(() => {
      window.__lcFrames = [];
      const t0 = performance.now();
      const snap = () => {
        const pane = document.querySelector(".lc-pane");
        const card = pane?.querySelector("[data-testid='pty-auq-card']");
        const composer = pane?.querySelector("[data-testid='composer']");
        const visible = (el) => !!el && el.getBoundingClientRect().height > 0 && getComputedStyle(el).visibility !== "hidden";
        const rows = pane ? [...pane.querySelectorAll("[data-testid='virtuoso-item-list'] > [data-index]")] : [];
        const lastRow = rows.at(-1);
        window.__lcFrames.push({
          t: Math.round(performance.now() - t0),
          card: visible(card),
          composer: visible(composer),
          lastTop: lastRow ? Math.round(lastRow.getBoundingClientRect().top) : null,
        });
        if (performance.now() - t0 < 2500) requestAnimationFrame(snap);
      };
      requestAnimationFrame(snap);
    });
    await p.locator("[data-testid='pty-auq-option']").first().click({ force: true });
    // Claude Code takes the answer: its screen leaves the question
    for (let k = 0; k < 3; k++) {
      await screenOf(p, "● Pear it is.\r\n\r\n❯ ");
      await p.waitForTimeout(250);
    }
    await settle(p, 1800);
    const frames = await p.evaluate(() => window.__lcFrames ?? []);
    const gap = frames.filter((f) => !f.card && !f.composer);
    let jumps = 0;
    let biggest = 0;
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i - 1].lastTop;
      const b = frames[i].lastTop;
      if (a === null || b === null) continue;
      const d = Math.abs(b - a);
      if (d > 4) jumps++;
      biggest = Math.max(biggest, d);
    }
    const cardGone = frames.findIndex((f) => !f.card);
    console.log(
      `    b763 answer: ${frames.length} frames over ${frames.at(-1)?.t ?? 0} ms; card gone at +${cardGone < 0 ? "never" : frames[cardGone].t} ms; ` +
        `${gap.length} frame(s) with neither card nor composer${gap.length ? ` (first at +${gap[0].t} ms)` : ""}; ${jumps} jump(s) of the last line, the biggest ${biggest} px`,
    );
    // measured clean 1.12 (one question): asserted; his blink was on a two-question form (B763 open)
    if (cardGone < 0) throw new Error("b763: the card never left after the answer");
    if (gap.length) throw new Error(`b763: ${gap.length} frame(s) with neither the card nor the composer`);
  },
});
