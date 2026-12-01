// Gate state B744 (the user live 2026-12-01; D0076): a new session's pane opens in its starting
// state. Recorded frame by frame (every animation frame for 3 s after the click, spawn held 1.5 s):
// from the first frame the pane exists until it is ready, the 'Starting the session' overlay is on
// it - no bare banner and composer in between.
import { step, settle } from "../harness.mjs";

await step("89-b744-new-session-frames-dark", {
  theme: "dark",
  width: 1400,
  extraInit: `window.__mockSpawnDelayMs = 1500;`,
  drive: async (p) => {
    await settle(p, 600);
    await p.evaluate(() => {
      window.__frames = [];
      const t0 = performance.now();
      const snap = () => {
        const pane = document.querySelector(".lc-pane");
        window.__frames.push({
          t: Math.round(performance.now() - t0),
          pane: !!pane,
          overlay: !!pane?.querySelector("[data-testid='spawning-overlay']"),
          ready: !!pane && pane.innerText.includes("C:/mock/alpha"),
        });
        if (performance.now() - t0 < 3000) requestAnimationFrame(snap);
      };
      requestAnimationFrame(snap);
    });
    const n = await p.getByText("alpha", { exact: true }).count();
    await (n > 1 ? p.getByText("alpha", { exact: true }).nth(1) : p.getByText("alpha", { exact: true }).first()).click({ force: true });
    await settle(p, 3300);
    const frames = await p.evaluate(() => window.__frames);
    const first = frames.findIndex((f) => f.pane);
    const readyAt = frames.findIndex((f) => f.ready);
    if (first < 0 || readyAt < 0) throw new Error(`b744: the pane never ${first < 0 ? "appeared" : "became ready"}`);
    const bare = frames.slice(first, readyAt).filter((f) => !f.overlay);
    console.log(`    b744 pane at +${frames[first].t} ms, ready at +${frames[readyAt].t} ms, ${readyAt - first} frames between, ${bare.length} without the starting overlay`);
    if (bare.length) throw new Error(`b744: ${bare.length} frame(s) of the new pane without its starting state, first at +${bare[0].t} ms`);
  },
});
