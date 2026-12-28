// The press into another pane alone: four quiet panes with a conversation each, 30 presses in turn, press -> second frame.
//   node scripts/render-audit.mjs --states scripts/perf/activate.mjs --out <dir>   (PERF_CPU=4 slows the CPU)
import { convo } from "../gate/fixtures.mjs";
import { step, spawnAgent, settle } from "../gate/harness.mjs";
import { emit } from "../gate/helpers.mjs";
const CPU = Number(process.env.PERF_CPU ?? 4);
await step("perf-activate", {
  width: 1600,
  height: 1000,
  drive: async (p) => {
    for (const [i, id] of ["alpha", "beta", "repo", "sandbox"].entries()) {
      await spawnAgent(p, id);
      for (let k = 0; k < 6; k++) await emit(p, convo.map((l) => (l.message?.id ? { ...l, message: { ...l.message, id: `${l.message.id}-${k}` } } : l)), `mock-sess-${i + 1}`);
    }
    await settle(p, 2500);
    const cdp = await p.context().newCDPSession(p);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
    const boxes = await p.locator(".lc-grid > .lc-pane").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }));
    await p.evaluate(() => {
      window.__t = [];
      document.addEventListener("pointerdown", () => { const t = performance.now(); requestAnimationFrame(() => requestAnimationFrame(() => window.__t.push(performance.now() - t))); }, true);
    });
    for (let n = 0; n < 34; n++) {
      await p.mouse.click(boxes[n % 4].x, boxes[n % 4].y);
      await p.waitForTimeout(260);
    }
    const t = (await p.evaluate(() => window.__t)).slice(4).sort((a, b) => a - b);
    console.log(`    perf-activate: median ${t[15].toFixed(0)} ms, lowest ${t[0].toFixed(0)}, 90 % ${t[26].toFixed(0)}, panes ${boxes.length}, cpu x${CPU}`);
  },
});
