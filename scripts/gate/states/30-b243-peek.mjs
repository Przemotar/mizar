// Gate states: B243 - the hidden sidebar's toggle stays clickable while the overlay slides in (owner
// report 2026-10-19: "when I hover the icon, for a moment I can't click it - the sliding out seems to
// break the click that would open it fully"). The cause (Windows): the hidden sidebar's corner cluster
// floats over the top-left pane's header, which is a window drag region (B155); WebView2 gives every
// point of a drag region's box to the OS unless the element there says no-drag, so a press on the
// toggle started a window drag - until the hover overlay slid in with a toggle of its own (a button,
// no-drag). Chromium in the gate does not act on regions, so the state checks what WebView2 reads,
// then that the point under the pointer stays a toggle through the overlay's slide and a click there
// pins the sidebar. Both platforms (the corner differs; macOS ignores the property).
import { join } from "node:path";
import { OUT } from "../env.mjs";
import { sid, convo, B14_BG_START } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle } from "../harness.mjs";

const threePanes = async (p) => {
  await spawnAndStream([...convo.slice(0, 4), ...B14_BG_START], sid)(p);
  await spawnAgent(p, "beta");
  await spawnAgent(p, "sandbox");
  await settle(p, 900);
};

for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`243-peek-toggle-${platform}-${theme}`, {
    width: 1512, height: 900, theme, platform,
    drive: async (p) => {
      await threePanes(p);
      await p.locator("[data-testid='sidebar-toggle']").click();
      await p.mouse.move(700, 400);
      await settle(p, 400);
      // the cause on Windows: WebView2 honours -webkit-app-region, and a drag region takes every point
      // inside its box unless an element there says no-drag - whatever sits on top. The cluster floats
      // over the top-left pane's header (a drag region, B155): its controls must say no-drag.
      const reg = await p.evaluate(() => {
        const region = (el) => {
          for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
            const v = getComputedStyle(n).getPropertyValue("-webkit-app-region").trim() || getComputedStyle(n).getPropertyValue("app-region").trim();
            if (v === "drag" || v === "no-drag") return v;
          }
          return "none";
        };
        return [...document.querySelectorAll("[data-testid='hidden-sidebar-cluster'] button, [data-testid='hidden-sidebar-cluster'] [data-testid='corner-usage']")].map((el) => {
          const b = el.getBoundingClientRect(), cx = b.left + b.width / 2, cy = b.top + b.height / 2;
          const under = [...document.querySelectorAll("*")].filter((d) => d !== el && !el.contains(d) && !d.contains(el) && getComputedStyle(d).getPropertyValue("-webkit-app-region").trim() === "drag")
            .some((d) => { const r = d.getBoundingClientRect(); return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom; });
          return { id: el.getAttribute("data-testid"), own: region(el), overDrag: under };
        });
      });
      console.log(`    b243 ${platform} regions: ${JSON.stringify(reg)}`);
      const eaten = reg.filter((r) => r.overDrag && r.own !== "no-drag");
      if (eaten.length) throw new Error(`b243: a corner control sits in the window's drag region (a press goes to the OS on Windows): ${JSON.stringify(eaten)}`);
      const tb = await p.locator("[data-testid='hidden-sidebar-cluster'] [data-testid='sidebar-toggle']").boundingBox();
      const x = tb.x + tb.width / 2, y = tb.y + tb.height / 2;
      await p.mouse.move(x, y, { steps: 4 });
      // sample the point under the pointer through the open delay and the slide
      const under = [];
      for (const ms of [40, 100, 140, 170, 200, 240, 330]) {
        under.push(await p.evaluate(([px, py, t0]) => new Promise((res) => setTimeout(() => {
          const el = document.elementFromPoint(px, py);
          res({ t: t0, toggle: !!el?.closest("[data-testid='sidebar-toggle']"), overlay: !!document.querySelector("[data-testid='sidebar-overlay']"), el: el ? `${el.tagName}.${el.className}`.slice(0, 60) : null });
        }, 0)), [x, y, ms]));
        await p.waitForTimeout(ms === 330 ? 0 : [40, 100, 140, 170, 200, 240, 330][[40, 100, 140, 170, 200, 240, 330].indexOf(ms) + 1] - ms);
      }
      console.log(`    b243 ${platform}: ${JSON.stringify(under)}`);
      const lost = under.filter((u) => !u.toggle);
      if (lost.length) throw new Error(`b243: a press would miss the toggle while the overlay slides in: ${JSON.stringify(lost)}`);
      if (!under.some((u) => u.overlay)) throw new Error("b243: the overlay never opened on hover");
      // a click in the middle of the slide pins the sidebar
      await p.mouse.move(700, 400);
      await settle(p, 500);
      await p.mouse.move(x, y, { steps: 2 });
      await p.waitForTimeout(170);
      await p.mouse.down();
      await p.mouse.up();
      await settle(p, 400);
      const pinned = await p.evaluate(() => ({ overlay: document.querySelectorAll("[data-testid='sidebar-overlay']").length, aside: document.querySelectorAll("aside.lc-sidebar").length }));
      console.log(`    b243 ${platform} click mid-slide: ${JSON.stringify(pinned)}`);
      if (pinned.overlay !== 0 || pinned.aside !== 1) throw new Error(`b243: a click mid-slide did not pin the sidebar: ${JSON.stringify(pinned)}`);
    },
  });
}

// ============================================================================ B286 (owner 2026-10-22)
// "The panel appears with a delay, does not disappear at once when the pointer leaves, a click to pin
// takes a moment before it docks to the left; once something white appeared and the panes shrank."
// The state pins from the open hover overlay and records every animation frame of the switch (is
// there a frame with neither the overlay nor a visible column? does the column slide in a second
// time? how many times does the grid move?), then freezes the switch's own animations at a few
// points and photographs each (`<state>-f<ms>.png`). It also times the close after the pointer
// leaves the overlay.
const B286_FRAME_MS = [0, 30, 60, 90, 135, 180];
/** Record each animation frame for `ms`: the overlay, the column (opacity / transform as drawn), the grid's left edge. */
const b286Record = (p, ms) => p.evaluate((dur) => {
  window.__b286 = [];
  const t0 = performance.now();
  // B311: the first sample is taken now, not at the next frame - a fast Chrome (the Mac) handled
  // the pin click before the first rAF, so the grid's move fell before the recording began.
  const sample = () => {
    const t = Math.round(performance.now() - t0);
    const ov = document.querySelector("[data-testid='sidebar-overlay']");
    const col = [...document.querySelectorAll("aside.lc-sidebar")].find((a) => !a.closest("[data-testid='sidebar-overlay']"));
    const cs = col ? getComputedStyle(col) : null;
    const grid = document.querySelector(".lc-grid")?.getBoundingClientRect();
    window.__b286.push({
      t,
      overlay: ov ? Number(getComputedStyle(ov).opacity) : null,
      col: cs ? Number(cs.opacity) : null,
      colX: col ? Math.round(col.getBoundingClientRect().left) : null,
      grid: grid ? Math.round(grid.left) : null,
    });
    return t;
  };
  const tick = () => {
    if (sample() < dur) requestAnimationFrame(tick);
  };
  sample();
  requestAnimationFrame(tick);
}, ms);
const b286Samples = (p) => p.evaluate(() => window.__b286 ?? []);

for (const [theme, platform] of [["dark", "win"], ["dark", "mac"], ["light", "win"], ["light", "mac"]]) {
  const name = `286-peek-pin-${platform}-${theme}`;
  await step(name, {
    width: 1512, height: 900, theme, platform,
    drive: async (p) => {
      await threePanes(p);
      await p.locator("[data-testid='sidebar-toggle']").click();
      await p.mouse.move(700, 400);
      await settle(p, 400);
      const tb = await p.locator("[data-testid='hidden-sidebar-cluster'] [data-testid='sidebar-toggle']").boundingBox();
      const x = tb.x + tb.width / 2, y = tb.y + tb.height / 2;
      const openOverlay = async () => {
        await p.mouse.move(700, 400);
        await p.mouse.move(x, y, { steps: 2 });
        await p.waitForSelector("[data-testid='sidebar-overlay']");
        await settle(p, 300);
      };
      // 1. the close after the pointer leaves the overlay (first frame the overlay is gone)
      await openOverlay();
      await p.mouse.move(150, 450, { steps: 3 });
      await b286Record(p, 700);
      await p.mouse.move(400, 450);
      await p.waitForTimeout(750);
      const leave = await b286Samples(p);
      const closedAt = leave.find((s) => s.overlay === null)?.t ?? null;
      // 2. pin from the open overlay: every frame of the switch
      await openOverlay();
      await b286Record(p, 400);
      await p.mouse.down();
      await p.mouse.up();
      await p.waitForTimeout(450);
      const frames = await b286Samples(p);
      const clickAt = frames.find((s) => s.overlay === null)?.t ?? 0;
      const sw = frames.filter((s) => s.t >= clickAt);
      const blank = sw.filter((s) => s.overlay === null && (s.col === null || s.col < 0.95));
      const slid = sw.filter((s) => s.colX !== null && s.colX !== 0);
      const gridMoves = frames.reduce((n, s, i) => n + (i > 0 && s.grid !== frames[i - 1].grid ? 1 : 0), 0);
      console.log(`    b286 ${platform}-${theme}: close after leave ${closedAt} ms; switch ${sw.length} frames, blank ${blank.length}, column off its place ${slid.length}, grid moves ${gridMoves}`);
      console.log(`    b286 ${platform}-${theme} frames: ${JSON.stringify(sw.slice(0, 14))}`);
      // 3. frame shots: unpin, open the overlay again, pin, freeze the switch's animations at points
      await p.locator("aside.lc-sidebar [data-testid='sidebar-toggle']").first().click();
      await settle(p, 300);
      await openOverlay();
      await p.evaluate(() => {
        document.querySelector("[data-testid='hidden-sidebar-cluster'] [data-testid='sidebar-toggle']").click();
        window.__b286anims = document.getAnimations();
        for (const a of window.__b286anims) a.pause();
      });
      for (const ms of B286_FRAME_MS) {
        await p.evaluate((t) => { for (const a of window.__b286anims) a.currentTime = t; }, ms);
        await p.screenshot({ path: join(OUT, `${name}-f${ms}.png`) });
      }
      await p.evaluate(() => { for (const a of window.__b286anims) a.finish(); });
      await p.mouse.move(700, 400);
      await settle(p, 300);
      if (closedAt === null || closedAt > 260) throw new Error(`b286: the overlay closed ${closedAt} ms after the pointer left (want ~120 ms + a frame)`);
      if (blank.length) throw new Error(`b286: ${blank.length} frame(s) with neither the overlay nor the column drawn: ${JSON.stringify(blank.slice(0, 4))}`);
      if (slid.length) throw new Error(`b286: the column slid in again after the overlay: ${JSON.stringify(slid.slice(0, 4))}`);
      if (gridMoves !== 1) throw new Error(`b286: the grid moved ${gridMoves} times while docking (want once)`);
    },
  });
}
