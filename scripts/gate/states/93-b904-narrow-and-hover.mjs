// Gate states B904 (the outside look before 0.2): the window at its smallest with the panel hidden - the
// corner pane kept its icons and lost "..." and the close x past its edge; and a row's hover buttons that
// covered half of its state.
import { convo, sid } from "../fixtures.mjs";
import { step, settle, spawnAndStream, spawnAgent } from "../harness.mjs";
import { emit } from "../helpers.mjs";

for (const platform of ["win", "mac"])
  await step(`93-b904-smallest-window-${platform}-dark`, {
    theme: "dark",
    platform,
    width: 1512,
    height: 760,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await spawnAgent(p, "beta");
      await p.setViewportSize({ width: 720, height: 760 });
      await settle(p, 700);
      const heads = await p.evaluate(() =>
        [...document.querySelectorAll(".lc-pane .lc-pane-header-row1")].map((h) => {
          const row = h.getBoundingClientRect();
          const buttons = [...h.querySelectorAll("button")].filter((b) => b.getBoundingClientRect().width > 0);
          const close = buttons.find((b) => /close/i.test(b.getAttribute("aria-label") ?? b.title));
          const name = h.querySelector(".agent")?.getBoundingClientRect().width ?? 0;
          return { width: Math.round(row.width), overflow: h.scrollWidth - h.clientWidth, name: Math.round(name), close: !!close && close.getBoundingClientRect().right <= row.right + 1, buttons: buttons.length };
        }),
      );
      console.log(`    b904 ${platform}: ${JSON.stringify(heads)}`);
      if (heads.length !== 2 || heads.some((h) => !h.close || h.overflow > 1 || h.name < 20)) throw new Error(`b904: a header past its pane: ${JSON.stringify(heads)}`);
    },
  });

await step("93-b904-row-hover-dark", {
  theme: "dark",
  width: 1512,
  height: 760,
  drive: async (p) => {
    // one row at rest (alpha, seen), one that waits (beta): one line and two
    await spawnAndStream(convo, sid)(p);
    await p.locator(".lc-grid > .lc-pane [data-testid='transcript']").first().click({ position: { x: 40, y: 40 }, force: true });
    await spawnAgent(p, "beta");
    await spawnAgent(p, "sandbox");
    await emit(p, "mock-sess-2", convo, 40);
    await settle(p, 900);
    for (const [name, kind] of [["alpha", "quiet"], ["beta", "needs-you"]]) {
      const row = p.locator("[data-testid='inbox-row']", { hasText: name });
      await row.hover();
      await settle(p, 250);
      const seen = await row.evaluate((r) => {
        const acts = r.querySelector(".lc-row-acts"), a = acts.getBoundingClientRect();
        // B911: the buttons lie over the row's end on a ground of their own; a word of the state is
        // whole beside them or wholly under them, never half
        const half = [...r.querySelectorAll(".word, .time")].filter((e) => {
          const b = e.getBoundingClientRect();
          const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          return b.width > 0 && w > 1 && h > 3 && b.left < a.left - 1;
        }).map((e) => e.textContent);
        return { attn: r.dataset.attention, said: [...r.querySelectorAll(".word, .time")].map((e) => e.textContent), half, buttons: a.width, ground: getComputedStyle(acts).backgroundColor };
      });
      console.log(`    b904 row ${name}: ${JSON.stringify(seen)}`);
      if (seen.attn !== kind || !seen.said.length) throw new Error(`b904: the row of ${name} is not the one this checks: ${JSON.stringify(seen)}`);
      if (seen.half.length || !seen.buttons || /rgba\(0, 0, 0, 0\)|transparent/.test(seen.ground)) throw new Error(`b904: the hover buttons over the state: ${JSON.stringify(seen)}`);
    }
  },
});
