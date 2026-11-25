// Gate state: B391 (report 2026-10-27-1042: an accidental Esc stopped the turn; the maintainer's pick 2026-11-01,
// variant 1 "Ask first", docs/redesign/b391/SPEC.md). A turn runs (Claude Code's spinner on the
// screen); Esc in the composer opens the card over the prompt box and sends nothing; a second Esc
// stops the turn ("Interrupt sent"). Dark Windows wide (full window), light Mac narrow (a 590-px-ish
// pane: the card must stay inside it).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const RULE = "─".repeat(120);
const spinner = (s) => ["⏺ Bash(pnpm gate --only 392-reveal)", "", `✻ Levitating… (${s}s · ↓ 3.1k tokens · esc to interrupt)`, "", RULE, "❯ ", RULE, "  ⏵⏵ manual mode on · esc to interrupt"];
const screen = (p, rows) =>
  p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
const interrupted = (p) => p.evaluate(() => /Interrupt sent/.test(document.querySelector("[data-testid='transcript']")?.innerText ?? ""));

for (const [theme, platform, width, second] of [
  ["dark", "win", 1440, false],
  ["light", "mac", 700, false],
  ["dark", "win", 1440, true],
]) {
  await step(`391-esc-confirm-${second ? "second-esc-stops" : "asks"}-${theme}-${width}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      for (const s of [1, 2, 3]) {
        await screen(p, spinner(s));
        await settle(p, 250);
      }
      await mustSee(p, "[data-testid='spinner-presence']", "the running turn");
      await p.locator("[data-testid='composer']").first().click({ force: true });
      await p.keyboard.press("Escape");
      await settle(p, 300);
      await mustSee(p, "[data-testid='esc-confirm']", "the confirm card");
      if (await interrupted(p)) throw new Error("b391: the first Esc interrupted the turn");
      const box = await p.evaluate(() => {
        const c = document.querySelector("[data-testid='esc-confirm']").getBoundingClientRect();
        const pane = document.querySelector(".lc-pane").getBoundingClientRect();
        return { inside: c.left >= pane.left - 1 && c.right <= pane.right + 1 && c.top >= pane.top - 1, w: Math.round(c.width) };
      });
      console.log(`    b391 ${theme} ${width}: ${JSON.stringify(box)}`);
      if (!box.inside) throw new Error(`b391: the card leaves the pane (${JSON.stringify(box)})`);
      if (!second) return;
      await p.keyboard.press("Escape");
      await settle(p, 500);
      if (await p.locator("[data-testid='esc-confirm']").count()) throw new Error("b391: the card stayed after the second Esc");
      if (!(await interrupted(p))) throw new Error("b391: the second Esc did not stop the turn");
    },
  });
}
