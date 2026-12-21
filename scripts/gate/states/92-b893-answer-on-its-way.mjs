// Gate state: B893 - an Edit's permission among four panes: its last choice is in view (the excerpt keeps
// one unchanged row beside each change), and an answer stays marked until Claude Code's screen moves on.
import { readFileSync } from "node:fs";
import { convo, sid } from "../fixtures.mjs";
import { step, spawnAndStream, spawnAgent, settle } from "../harness.mjs";
import { mustSee, mustSeeText } from "../helpers.mjs";

const ROWS = ["1  export const price0 = 0;", "2  export const price1 = 3;", "3  export const price2 = 6;", "4 -export const price3 = 9;", "4 +// the price of three", "5 +export const price3 = 100;", "6  export const price4 = 12;", "7  export const price5 = 15;", "8  export const price6 = 18;"].map((l) => ` ${l}`);
const RAW = readFileSync(new URL("../../../src/lib/tui-fixtures/permission-edit-2.1.303.txt", import.meta.url), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n").map((l) => (/^[╌─]{20,}/.test(l) ? l.slice(0, 80) : l));
// Claude Code's own screen, its excerpt swapped for one with three rows around the change
const from = RAW.findIndex((l) => l.startsWith("╌")) + 1;
const SCREEN = [...RAW.slice(0, from), ...ROWS, ...RAW.slice(RAW.findIndex((l, i) => i > from && l.startsWith("╌")))].join("\r\n");

for (const theme of ["dark", "light"]) {
  await step(`92-b893-answer-on-its-way-${theme}`, {
    theme,
    width: 1920,
    height: 1040,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      for (const name of ["beta", "repo", "sandbox"]) await spawnAgent(p, name);
      await settle(p, 1200); // the four panes stand (a resize clears the mock terminal)
      for (let k = 0; k < 12; k++) {
        await p.evaluate(([s, c]) => window.__mockEmit("session:" + s, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + SCREEN]);
        await settle(p, 600);
        if (k > 1 && (await p.locator("[data-testid='pty-auq-file']").count())) break;
      }
      await mustSee(p, "[data-testid='pty-auq-file'] [data-diff='add']", "the change");
      const r = await p.evaluate(() => {
        const last = [...document.querySelectorAll("[data-testid='pty-auq-option']")].at(-1);
        const view = last.closest("[data-testid='transcript']").getBoundingClientRect();
        return { label: last.textContent, below: Math.round(last.getBoundingClientRect().bottom - view.bottom), rows: document.querySelectorAll(".lc-auq-file-row").length };
      });
      console.log(`    b893: ${JSON.stringify(r)}`);
      if (r.below > 0) throw new Error(`b893: the last choice is cut off: ${JSON.stringify(r)}`);
      await p.locator("[data-testid='pty-auq-option']").first().click();
      await p.waitForTimeout(450); // past the pop: the card stood untouched here
      await mustSee(p, "[data-testid='pty-auq-card'][data-answering='1'] [data-answered='1']", "the answer on its way");
      await mustSeeText(p, "Sending your answer…", "the foot says so");
    },
  });
}
