// Gate state: B895 - a question that comes in one of four panes: the pane never stands blank while its card
// enters (the conversation is scrolled out of view at once, and the card came from opacity 0).
import { readFileSync } from "node:fs";
import { convo, sid } from "../fixtures.mjs";
import { step, spawnAndStream, spawnAgent, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const SCREEN = readFileSync(new URL("../../../src/lib/tui-fixtures/permission-edit-2.1.303.txt", import.meta.url), "utf8")
  .split("\n---\n")[1].replace(/\n$/, "").split("\n").map((l) => (/^[╌─]{20,}/.test(l) ? l.slice(0, 80) : l)).join("\r\n");

await step("92-b895-question-arrives-dark", {
  theme: "dark",
  width: 1920,
  height: 1040,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    for (const name of ["beta", "repo", "sandbox"]) await spawnAgent(p, name);
    await settle(p, 1200);
    await p.evaluate(() => {
      window.__b895 = null;
      document.addEventListener("animationstart", (e) => {
        if (e.target.dataset?.testid !== "pty-auq-card") return;
        const a = e.target.getAnimations().find((x) => x.animationName === e.animationName);
        window.__b895 = { name: e.animationName, from: Number(a?.effect.getKeyframes()[0].opacity) };
      }, true);
    });
    for (let k = 0; k < 12; k++) {
      await p.evaluate(([s, c]) => window.__mockEmit("session:" + s, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + SCREEN]);
      await settle(p, 500);
      if (await p.evaluate(() => window.__b895 !== null)) break;
    }
    await mustSee(p, "[data-testid='pty-auq-card']", "the card");
    const r = await p.evaluate(() => window.__b895);
    console.log(`    b895: ${JSON.stringify(r)}`);
    if (!r || !(r.from >= 0.5)) throw new Error(`b895: the card enters from nothing: ${JSON.stringify(r)}`);
  },
});
