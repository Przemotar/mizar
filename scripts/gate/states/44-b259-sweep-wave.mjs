// Gate state: B259 (owner pick 2026-10-21, "opcja B") - the working bands run as one wave across
// the panes: a pane 0.35 s later per column to its left, 0.2 s later per row above it; the sidebar
// rows 0.2 s later per row. Four working panes at his window (2048 px); every animation is paused
// at one moment, so the shot shows the bands at four places of one wave (docs/redesign/b259,
// version B of the mockup, at the same width).
import { convo } from "../fixtures.mjs";
import { step, spawnAgent, settle } from "../harness.mjs";
import { emit } from "../helpers.mjs";

const fourWorking = async (p) => {
  const names = ["alpha", "beta", "sandbox", "repo"];
  for (const name of names) await spawnAgent(p, name);
  const pane = (i) => p.locator(".lc-grid > .lc-pane").nth(i);
  for (let i = 0; i < names.length; i++) {
    const box = pane(i).locator("[data-testid='composer']").first();
    await box.click({ force: true });
    await box.fill("Check the repo state, please.");
    await p.keyboard.press("Enter");
    await settle(p, 250);
    await emit(p, `mock-sess-${i + 1}`, convo.slice(0, 3).map((ev) => ({ ...ev, session_id: `mock-sess-${i + 1}` })), 40);
  }
};

for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`259-sweep-wave-${platform}-${theme}`, {
    width: 2048, height: 1112, theme, platform,
    drive: async (p) => {
      await fourWorking(p);
      await settle(p, 1500);
      const got = await p.evaluate(() => {
        const panes = [...document.querySelectorAll(".lc-grid > .lc-pane")];
        const anims = document.getAnimations().filter((a) => a.animationName === "lc-b217-sweep");
        const start = (el) => anims.find((a) => a.effect?.target === el)?.startTime ?? null;
        const pane = panes.map((el) => ({ attn: el.getAttribute("data-attn"), start: start(el.querySelector(".lc-pane-sweep")) }));
        const rows = [...document.querySelectorAll(".lc-sidebar .lc-sb-session")].map((el) => start(el));
        // hold every band where it is now, all at the same moment
        const now = document.timeline.currentTime;
        for (const a of document.getAnimations()) a.pause();
        return { pane, rows, now };
      });
      console.log(`    b259 ${platform}: ${JSON.stringify(got)}`);
      const starts = got.pane.map((x) => x.start);
      if (got.pane.some((x) => x.attn !== "working")) throw new Error(`b259: not all panes work: ${JSON.stringify(got.pane)}`);
      if (JSON.stringify(starts) !== JSON.stringify([0, 350, 200, 550])) throw new Error(`b259: the bands are not on the wave: ${JSON.stringify(starts)}`);
      if (got.rows.some((s, i) => s !== null && s !== i * 200)) throw new Error(`b259: the sidebar rows are not on the wave: ${JSON.stringify(got.rows)}`);
    },
  });
}
