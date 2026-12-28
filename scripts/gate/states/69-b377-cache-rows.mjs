// Gate states: B377 (his voice notes 2026-10-24; delegated pick 2026-10-27, docs/redesign/b377/SPEC.md).
// The left panel's rows of three finished, seen sessions say when the last message was, and their
// tooltips whether the prompt cache is warm (B911: no longer in the row): 12 min ago (warm), 50 min
// ago (warm until ...), 70 min ago (cold); the youngest minimized keeps its age, its sign an outline.
// The app's clock is moved, so the ages need no waiting. Dark wide, light narrow.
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
          return { time: r.querySelector(".time")?.textContent ?? "", title: r.getAttribute("title") ?? "" };
        }),
      );
      console.log(`    b377 ${theme}: ${JSON.stringify(rows)}`);
      // B911: the row says how long, its tooltip whether the prompt cache still holds
      const want = [["1h", /Prompt cache cold since \d/], ["50m", /Prompt cache warm until \d/], ["12m", /Prompt cache warm until \d/]];
      for (const [i, [time, cache]] of want.entries()) {
        if (rows[i]?.time !== time || !cache.test(rows[i]?.title)) throw new Error(`b377: row ${i} reads ${JSON.stringify(rows[i])}, not ${time} (${cache})`);
      }
      // the youngest minimized: its age stays, its sign turns into an outline
      await p.locator(".lc-grid > .lc-pane").nth(2).click({ position: { x: 60, y: 60 }, force: true });
      await p.keyboard.press("Control+Shift+M");
      await settle(p, 900);
      const min = await p.evaluate(() => [...document.querySelectorAll(".lc-row")].filter((e) => e.querySelector(".lc-row-sign[data-off]")).map((e) => [e.querySelector(".name").textContent, e.querySelector(".time")?.textContent ?? "", e.querySelector(".lc-row-main").title]));
      console.log(`    b377 ${theme} minimized: ${JSON.stringify(min)}`);
      if (min.length !== 1 || min[0][0] !== "repo" || min[0][1] !== "12m" || !/Not on the screen/.test(min[0][2])) throw new Error(`b377: the minimized row should read "repo 12m", off the screen: ${JSON.stringify(min)}`);
    },
  });
}
