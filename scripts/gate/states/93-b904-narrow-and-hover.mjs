// Gate states B904 (the outside look before 0.2): the window at its smallest with the panel hidden - the
// corner pane kept its icons and lost "..." and the close x past its edge; and a row's hover buttons that
// covered half of its state.
import { convo, sid } from "../fixtures.mjs";
import { step, settle, spawnAndStream, spawnAgent } from "../harness.mjs";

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
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await settle(p, 500);
    const row = p.locator("[data-testid='inbox-row']").first();
    await row.hover();
    await settle(p, 250);
    const seen = await row.evaluate((r) => ({
      state: getComputedStyle(r.querySelector(".lc-sb-session-state")).visibility,
      buttons: r.querySelector(".lc-inbox-hacts").getBoundingClientRect().width > 0,
    }));
    if (seen.state !== "hidden" || !seen.buttons) throw new Error(`b904: the hover buttons over the state: ${JSON.stringify(seen)}`);
  },
});
