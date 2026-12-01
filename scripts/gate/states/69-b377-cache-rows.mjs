// Gate states: B377 (his voice notes 2026-10-24; delegated pick 2026-10-27, docs/redesign/b377/SPEC.md).
// The Open sessions rows of three finished, seen sessions say when the last message was and whether
// the prompt cache is warm: one 12 min ago ("12m · warm"), one 50 min ago (its last quarter-hour:
// "50m · warm" in the footer's yellow), one 70 min ago ("1h 10m · cold"); the youngest minimized
// keeps its arrow. The app's clock is moved, so the ages need no waiting. Dark wide, light narrow.
import { convo } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle, ensureSidebar } from "../harness.mjs";
import { emit } from "../helpers.mjs";

const CLOCK = `(() => { const real = Date.now.bind(Date); Date.now = () => real() + (window.__clockOffset || 0); })();`;
const advance = (p, ms) => p.evaluate((d) => { window.__clockOffset = (window.__clockOffset || 0) + d; }, ms);
const MIN = 60_000;
const seen = async (p, i) => {
  await p.locator(".lc-grid > .lc-pane").nth(i).locator("[data-testid='transcript']").first().click({ position: { x: 40, y: 40 }, force: true });
  await settle(p, 300);
};

for (const [theme, width] of [["dark", 1512], ["light", 1100]]) {
  await step(`377-cache-rows-${theme}`, {
    theme,
    width,
    height: 900,
    extraInit: CLOCK,
    drive: async (p) => {
      await spawnAndStream(convo, "mock-sess-1")(p);
      await seen(p, 0);
      await advance(p, 20 * MIN);
      await spawnAgent(p, "beta");
      await emit(p, "mock-sess-2", convo, 40);
      await seen(p, 1);
      await advance(p, 38 * MIN);
      await spawnAgent(p, "repo");
      await emit(p, "mock-sess-3", convo, 40);
      await seen(p, 2);
      await advance(p, 12 * MIN);
      await ensureSidebar(p);
      await settle(p, 1500);
      const rows = await p.evaluate(() =>
        [...document.querySelectorAll("[data-testid='sidebar-session-row']")].sort((a, b) => {
      // B628: the Inbox orders rows by what came back to him; these checks read them in grid order
      const order = [...document.querySelectorAll(".lc-grid > .lc-pane [data-tab-id]")].map((e) => e.getAttribute("data-tab-id"));
      const pos = (r) => order.indexOf(r.closest("[data-row]")?.getAttribute("data-row") ?? "");
      return pos(a) - pos(b);
    }).map((r) => {
          const st = r.querySelector("[data-testid='sidebar-session-state']");
          return { text: st?.textContent ?? "", tone: st?.getAttribute("data-cache") ?? null, title: r.getAttribute("title") ?? "" };
        }),
      );
      console.log(`    b377 ${theme}: ${JSON.stringify(rows.map((r) => [r.text, r.tone]))}`);
      const want = [["1h 10m · cold", "cold"], ["50m · warm", "ending"], ["12m · warm", "warm"]];
      for (const [i, [text, tone]] of want.entries()) {
        if (rows[i]?.text !== text || rows[i]?.tone !== tone) throw new Error(`b377: row ${i} reads ${JSON.stringify(rows[i])}, not ${text} (${tone})`);
      }
      if (!/Prompt cache warm until \d/.test(rows[2].title)) throw new Error(`b377: the tooltip does not say until when: ${rows[2].title}`);
      // the ending tone is the footer's yellow, readable on the sidebar
      const c = await p.evaluate(() => {
        const st = document.querySelectorAll("[data-testid='sidebar-session-state']")[1];
        return st ? getComputedStyle(st).color : null;
      });
      console.log(`    b377 ${theme} ending colour: ${c}`);
      // the youngest minimized: its words stay, with the arrow
      await p.locator(".lc-grid > .lc-pane").nth(2).click({ position: { x: 60, y: 60 }, force: true });
      await p.keyboard.press("Control+Shift+M");
      await settle(p, 900);
      const min = await p.evaluate(() => [...document.querySelectorAll("[data-testid='sidebar-session-state']")].map((e) => e.textContent));
      console.log(`    b377 ${theme} minimized: ${JSON.stringify(min)}`);
      if (!min.includes("12m · warm ↥")) throw new Error(`b377: the minimized row should read "12m · warm ↥": ${JSON.stringify(min)}`);
    },
  });
}
