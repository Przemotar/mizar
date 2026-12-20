// Gate states: B251 (owner 2026-10-19, a shot: a message stuck in the tray as "Claude Code queue ·
// goes in at the next pause", Edit greyed out, the text cut off - "I cannot even copy its text"):
// a message Claude Code never took has a working Edit (back into the box), every row a Copy, and a
// click on the text shows all of it. Wide dark (Windows) and a narrow light pane (Mac).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";

const TEXT = "And for the nostalgia it would be nice if the UI elements, the panels and the buttons looked like the old game's, with its frames and its gold trim, so the whole thing feels like home";

for (const [theme, platform, width] of [["dark", "win", 1512], ["light", "mac", 760]]) {
  await step(`251-tray-recover-${platform}-${theme}`, {
    width, height: 854, theme, platform,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await p.evaluate(([s2, text]) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", {
        detail: { sessionId: s2, text, attachmentPaths: [], msgId: "b251", midTurn: true },
      })), [sid, TEXT]);
      await settle(p, 400);
      // C2: a click shows the whole message, and its actions with Copy
      await p.locator("[data-testid='tray-item-text']").first().click();
      await settle(p, 200);
      const g = await p.evaluate(() => {
        const row = document.querySelector("[data-testid='tray-cc-item']");
        const r = row?.getBoundingClientRect();
        const btns = [...(row?.querySelectorAll("button") ?? [])].map((b) => ({ t: b.textContent, off: b.disabled, r: Math.round(b.getBoundingClientRect().right) }));
        return { row: r ? Math.round(r.right) : null, btns };
      });
      console.log(`    b251 ${platform}: ${JSON.stringify(g)}`);
      const by = (t) => g.btns.find((b) => b.t === t);
      if (!by("Copy")) throw new Error("b251: no Copy on the tray row");
      if (!by("Edit") || by("Edit").off) throw new Error("b251: Edit is off for a message Claude Code never took");
      if (g.btns.some((b) => b.r > g.row)) throw new Error(`b251: a button runs past the row: ${JSON.stringify(g)}`);
      const full = await p.locator("[data-testid='tray-item-text'][data-full='1']").count();
      if (full !== 1) throw new Error("b251: a click on the text does not show the whole message");
    },
  });
}
