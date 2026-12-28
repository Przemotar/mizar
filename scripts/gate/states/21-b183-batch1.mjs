// Gate states: B183 batch 1 - panes and the sidebar (docs/redesign/b183/SPEC.md items 1, 2, 3, 14,
// 19, 24). Each moment is caught part-way: the app's own clean-up timers are held (HOLD below) and
// the moment's animations paused at a time, so the shot shows the effect and two runs never differ.
//   b183-1-land-*        Ctrl+1 jumps to alpha: the neutral landing light at its peak (a mouse click
//                        into beta before it played none)
//   b183-2-turn-end-dark beta's turn ends while he is in alpha: the working loops 90 ms into their fade
//   b183-3-melt-*        he picks up warm beta: the glow 120 ms into its 240 ms melt
//   b183-14-restore-dark beta comes back from the dock: the ghost part-way from the chip to its slot
//   b183-19-row-join-dark a new Open sessions row rises in; the rows already there play nothing
//   b183-24-jump-dark    the jump button rose in after a scroll; the jump lands at once and the last
//                        screen settles up from 16 px
//   b183-batch1-off-dark Motion Off: none of them plays
import { sid, convo, DOCK_VISIBLE } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle, ensureSidebar } from "../harness.mjs";
import { emit, pauseAt, longConvo, sessionRowOf } from "../helpers.mjs";

// the app's clock, movable (as 19-b217): a pane "works" 25 s without the gate waiting 25 s
const CLOCK = `(() => { const real = Date.now.bind(Date); Date.now = () => real() + (window.__clockOffset || 0); })();`;
// While window.__hold is set, a timer of 100-1000 ms (the moments' clean-ups: LAND_MS + tail, the
// 180 / 240 ms fades) never fires, so the attribute that draws the moment stays for the shot.
const HOLD = `(() => { const st = window.setTimeout.bind(window); window.setTimeout = (f, ms, ...a) => (window.__hold && ms >= 100 && ms <= 1000) ? -1 : st(f, ms, ...a); })();`;
const MOTION_OFF = `window.localStorage.setItem("cl-motion-v1", "off");`;
const advance = (p, ms) => p.evaluate((d) => { window.__clockOffset = (window.__clockOffset || 0) + d; }, ms);
const holdTimers = (p) => p.evaluate(() => { window.__hold = true; });

const PANE = ".lc-grid > .lc-pane";
const pane = (p, i) => p.locator(PANE).nth(i);
const pressIn = (p, i) => pane(p, i).locator("[data-testid='transcript']").first().click({ position: { x: 40, y: 40 }, force: true });
const goTo = async (p, i) => {
  await ensureSidebar(p);
  await (await sessionRowOf(p, i)).click({ force: true });
  await settle(p, 30);
};
const send = async (p, i, text) => {
  const box = pane(p, i).locator("[data-testid='composer']").first();
  await box.click({ force: true });
  await box.fill(text);
  await p.keyboard.press("Enter");
  await settle(p, 300);
};
const paneAttrs = (p) =>
  p.evaluate((sel) => [...document.querySelectorAll(sel)].map((el) => ({
    arrived: el.classList.contains("lc-pane-arrived"),
    land: el.getAttribute("data-land"),
    attn: el.getAttribute("data-attn"),
    attnEnd: el.getAttribute("data-attn-end"),
    warm: el.getAttribute("data-warm"),
  })), PANE);
/** Pause every animation on (or inside) pane i at `ms`; returns how many. */
const pauseIn = (p, i, ms) =>
  p.evaluate(([sel, n, t]) => {
    const el = document.querySelectorAll(sel)[n];
    let k = 0;
    for (const a of document.getAnimations()) {
      const tg = a.effect?.target;
      if (!el || !tg || !(tg === el || el.contains(tg))) continue;
      a.pause();
      a.currentTime = t;
      k++;
    }
    return k;
  }, [PANE, i, ms]);
/** The animations running on (or inside) pane i, by name. */
const animsIn = (p, i) =>
  p.evaluate(([sel, n]) => {
    const el = document.querySelectorAll(sel)[n];
    return document.getAnimations().filter((a) => el && (a.effect?.target === el || el.contains(a.effect?.target))).map((a) => a.animationName ?? a.transitionProperty ?? "web-animation");
  }, [PANE, i]);

/** alpha (the state's pane) and beta, which runs a turn while he is in alpha (19-b217's arrival,
 *  stopped before the turn ends). */
const betaWorking = async (p) => {
  await spawnAndStream(convo, sid)(p);
  await spawnAgent(p, "beta");
  await send(p, 1, "Run the tests, please.");
  await emit(p, "mock-sess-2", convo.slice(0, 3), 60);
  await settle(p, 900);
  await goTo(p, 0);
  await settle(p, 900);
  await advance(p, 25_000);
  await settle(p, 300);
};
const betaWarm = async (p) => {
  // the headless window has no focus of its own; the app's window is focused while he works in it
  await p.evaluate(() => window.dispatchEvent(new Event("focus")));
  await betaWorking(p);
  await emit(p, "mock-sess-2", convo.slice(3), 60);
  await p.waitForFunction(() => document.querySelectorAll(".lc-grid > .lc-pane")[1]?.hasAttribute("data-warm"), null, { timeout: 8000 }).catch(() => {});
  // the arrival's own 2.4 s plays out; the glow then stands at its settled level
  await settle(p, 2600);
};

for (const [theme, width] of [["dark", 1440], ["light", 1100]]) {
  // (1) the landing light: a mouse click gets none, a keyboard jump gets it
  await step(`b183-1-land-${theme}`, {
    theme,
    width,
    extraInit: HOLD,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await spawnAgent(p, "beta");
      await settle(p, 1200);
      await pressIn(p, 0);
      await settle(p, 200);
      const click = (await paneAttrs(p))[0];
      await holdTimers(p);
      await p.keyboard.press("Control+2");
      await settle(p, 30);
      const g = { click, jump: (await paneAttrs(p))[1] };
      g.paused = await pauseIn(p, 1, 120);
      console.log(`    b183 land ${theme}: ${JSON.stringify(g)}`);
      if (g.click.arrived) throw new Error(`b183-1: a mouse click into a pane played the landing light: ${JSON.stringify(g)}`);
      if (!g.jump.arrived || !/^[ab]$/.test(g.jump.land ?? "")) throw new Error(`b183-1: Ctrl+2 played no landing light: ${JSON.stringify(g)}`);
      if (g.paused < 1) throw new Error(`b183-1: no landing animation to hold: ${JSON.stringify(g)}`);
    },
  });

  // (3) the glow melts when he picks the warm pane up
  await step(`b183-3-melt-${theme}`, {
    theme,
    width,
    extraInit: CLOCK + HOLD,
    drive: async (p) => {
      await betaWarm(p);
      const before = (await paneAttrs(p))[1];
      await holdTimers(p);
      // B241: a press in the pane picks it up (going to it from the sidebar no longer does)
      await pressIn(p, 1);
      const g = { before, after: (await paneAttrs(p))[1] };
      g.paused = await pauseIn(p, 1, 120);
      console.log(`    b183 melt ${theme}: ${JSON.stringify(g)}`);
      if (!g.before.warm) throw new Error(`b183-3: beta never warmed: ${JSON.stringify(g)}`);
      if (g.after.warm !== "leave") throw new Error(`b183-3: picking beta up did not melt its glow: ${JSON.stringify(g)}`);
      // the melt shows alone: no landing light over a melting pane
      if (g.after.land) throw new Error(`b183-1/3: a melting pane also carries the landing light: ${JSON.stringify(g)}`);
    },
  });
}

// (2) the turn ends: the header band and the breath fade instead of a cut
await step("b183-2-turn-end-dark", {
  width: 1440,
  extraInit: CLOCK + HOLD,
  drive: async (p) => {
    await betaWorking(p);
    const before = (await paneAttrs(p))[1];
    await holdTimers(p);
    await emit(p, "mock-sess-2", convo.slice(3), 40);
    await p.waitForFunction(() => document.querySelectorAll(".lc-grid > .lc-pane")[1]?.hasAttribute("data-attn-end"), null, { timeout: 8000 }).catch(() => {});
    const g = { before, after: (await paneAttrs(p))[1] };
    g.paused = await pauseIn(p, 1, 90);
    console.log(`    b183 turn end: ${JSON.stringify(g)}`);
    if (g.before.attn !== "working") throw new Error(`b183-2: beta was not working: ${JSON.stringify(g)}`);
    if (g.after.attn === "working" || g.after.attnEnd !== "1") throw new Error(`b183-2: the turn end did not fade the working loops: ${JSON.stringify(g)}`);
  },
});

// (14) back from the dock: the reverse of the minimize flight
await step("b183-14-restore-dark", {
  width: 1440,
  extraInit: DOCK_VISIBLE + HOLD,
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    await spawnAgent(p, "beta");
    await settle(p, 900);
    await pane(p, 1).locator("[data-testid='pane-minimize']").first().click({ force: true });
    await p.locator("[data-testid='dock-chip']").first().waitFor({ timeout: 4000 });
    await settle(p, 900);
    await holdTimers(p);
    await p.locator("[data-testid='dock-chip']").first().click({ force: true });
    await p.waitForFunction(() => document.querySelectorAll(".lc-dock-ghost").length > 0, null, { timeout: 2000 }).catch(() => {});
    const g = await p.evaluate(() => ({
      ghosts: document.querySelectorAll(".lc-dock-ghost").length,
      open: document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])").length,
    }));
    g.paused = await pauseAt(p, ".lc-dock-ghost", 150);
    console.log(`    b183 restore: ${JSON.stringify(g)}`);
    if (g.ghosts !== 1) throw new Error(`b183-14: expected one ghost flying back, saw ${g.ghosts}`);
    if (g.open !== 2) throw new Error(`b183-14: beta is not back in the grid: ${JSON.stringify(g)}`);
  },
});

// (19) a new Open sessions row rises in; the rows already there play nothing
await step("b183-19-row-join-dark", {
  width: 1440,
  extraInit: HOLD,
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    await settle(p, 600);
    await p.evaluate(() => {
      window.__risen = [];
      new MutationObserver(() => {
        for (const r of document.querySelectorAll("[data-testid='session-inbox'] .lc-row")) {
          if (r.classList.contains("lc-enter-rise") && !window.__risen.includes(r.textContent)) window.__risen.push(r.textContent);
        }
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
    });
    await holdTimers(p);
    await spawnAgent(p, "beta");
    const g = await p.evaluate(() => ({
      rows: [...document.querySelectorAll("[data-testid='sidebar-session-row']")].map((r) => r.textContent?.trim()),
      risen: window.__risen.map((t) => t?.trim()),
    }));
    g.paused = await pauseAt(p, "[data-testid='session-inbox'] .lc-row", 60);
    console.log(`    b183 row join: ${JSON.stringify(g)}`);
    if (g.rows.length !== 2) throw new Error(`b183-19: two rows expected: ${JSON.stringify(g)}`);
    // the row's text changes as beta starts ("starting"), so it can be recorded twice - all beta
    if (!g.risen.length || g.risen.some((t) => !/^BEbeta/.test(t ?? ""))) throw new Error(`b183-19: only the new row (beta) rises in: ${JSON.stringify(g)}`);
  },
});

// (24) jump to the end: the button rose in, the jump is instant, the column settles up
// B484: the fixture repeated one turn under the same message ids, which merge into one; it stood a
// few header rows above the view's height, and one-step cards without a header took them away. Thirty
// distinct turns make a conversation that is really long.
const LONG = longConvo("b183", sid);
await step("b183-24-jump-dark", {
  width: 1440,
  drive: async (p) => {
    await spawnAndStream(LONG, sid)(p);
    await p.evaluate(() => { const el = document.querySelector("[data-testid='transcript']"); if (!el) return; el.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true })); el.scrollTop = 0; }); // his wheel (B834: a move up with no hand, as rows come in, is the list's own)
    await p.locator("[data-testid='jump-to-end']").waitFor({ timeout: 4000 });
    const risen = await p.evaluate(() => document.querySelector("[data-testid='jump-to-end']")?.classList.contains("lc-enter-rise") ?? null);
    // a DOM click: Playwright's own click scrolls the target into view first, and while the button
    // rises in that scroll moved the pane sideways (a test artifact - a mouse click scrolls nothing)
    await p.evaluate(() => document.querySelector("[data-testid='jump-to-end']")?.click());
    await settle(p, 40);
    const g = await p.evaluate(() => {
      const sc = document.querySelector("[data-testid='transcript']");
      const col = sc?.firstElementChild;
      const settle = document.getAnimations().find((a) => a.effect?.target === col);
      return { risen: null, gap: sc ? Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight) : null, settle: !!settle };
    });
    g.risen = risen;
    g.scrolledX = await p.evaluate(() => [...document.querySelectorAll("*")].filter((e) => e.scrollLeft > 0).map((e) => `${e.tagName}.${String(e.className).slice(0, 40)}:${e.scrollLeft}`));
    g.paused = await pauseAt(p, "[data-testid='transcript'] > *", 60);
    console.log(`    b183 jump: ${JSON.stringify(g)}`);
    if (!g.risen) throw new Error(`b183-24: the button did not rise in after a scroll: ${JSON.stringify(g)}`);
    if (!g.settle) throw new Error(`b183-24: no settle after the jump: ${JSON.stringify(g)}`);
    if (g.scrolledX.length) throw new Error(`b183-24: something scrolled sideways: ${g.scrolledX}`);
    if (g.gap > 60) throw new Error(`b183-24: the jump did not land at the end at once (${g.gap} px left)`);
  },
});

// Motion Off: a keyboard jump, a pick-up and a jump to the end play nothing
await step("b183-batch1-off-dark", {
  width: 1440,
  extraInit: MOTION_OFF + HOLD,
  drive: async (p) => {
    await spawnAndStream(LONG, sid)(p);
    await spawnAgent(p, "beta");
    await settle(p, 1200);
    await holdTimers(p);
    await p.keyboard.press("Control+1");
    await settle(p, 30);
    const g = { land: (await paneAttrs(p))[0].land, anims: (await animsIn(p, 0)).filter((n) => /b183/.test(n)) };
    await p.evaluate(() => { const el = document.querySelector("[data-testid='transcript']"); if (!el) return; el.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true })); el.scrollTop = 0; }); // his wheel (B834: a move up with no hand, as rows come in, is the list's own)
    await p.locator("[data-testid='jump-to-end']").first().waitFor({ timeout: 4000 });
    await p.locator("[data-testid='jump-to-end']").first().click();
    await settle(p, 30);
    g.settle = await p.evaluate(() => { const col = document.querySelector("[data-testid='transcript']")?.firstElementChild; return document.getAnimations().some((a) => a.effect?.target === col); });
    console.log(`    b183 batch 1 off: ${JSON.stringify(g)}`);
    if (g.land || g.anims.length) throw new Error(`b183 off: the landing light plays under Motion Off: ${JSON.stringify(g)}`);
    if (g.settle) throw new Error(`b183 off: the jump settles under Motion Off: ${JSON.stringify(g)}`);
  },
});
