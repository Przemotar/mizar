// Gate states: B224 - a pane into a place in the order (owner pick C, docs/redesign/b224/SPEC.md).
// Six panes at his window (2048 x 1112), the sixth dragged by its grip with Playwright's mouse:
//   b224-insert-*        the pointer rests on the gap between places 1 and 2: the card at 42 %, a
//                        ghost card standing in the gap, every other pane where it was
//   b224-swap-*          the pointer on the middle of place 5: that pane dimmed with "Swap"
//   b224-cancel-*        Esc mid-drag, 70 ms into the 180 ms return: the pane between card and home
//   b224-after-insert-*  released in the gap: the order is 1, 6, 2, 3, 4, 5
// Dark is the Windows twin, light the Mac one (the gesture is pointer events on both).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle } from "../harness.mjs";
import { emit } from "../helpers.mjs";

const W = 2048, H = 1112;
const USAGE = `localStorage.setItem("cl-usage-api-v1", "true"); window.__mockUsageQuota = { available: true, reason: null, five_hour_pct: 30, five_hour_resets_at: new Date(Date.now() + 126 * 60000).toISOString(), seven_day_pct: 12, seven_day_resets_at: new Date(Date.now() + 130 * 3600000).toISOString(), age_seconds: 20, stale: false };
window.__mockAccount = { display_name: "Owner", email: null, plan: "Max", initials: "OW" };`;

const sixPanes = async (p) => {
  await spawnAndStream(convo.slice(0, 4), sid)(p);
  for (const id of ["repo", "beta", "sandbox", "alpha", "beta"]) await spawnAgent(p, id);
  for (let i = 2; i <= 6; i++) await emit(p, "mock-sess-" + i, convo, 20);
  await settle(p, 1200);
};

/** The visible tiles by slot: id, box, and the drawn transform's scale. */
const tiles = (p) =>
  p.evaluate(() =>
    [...document.querySelectorAll(".lc-grid > [data-grid-tab][data-slot]")]
      .map((el) => {
        const r = el.getBoundingClientRect();
        const m = new DOMMatrixReadOnly(getComputedStyle(el).transform === "none" ? undefined : getComputedStyle(el).transform);
        return { id: el.getAttribute("data-grid-tab"), slot: Number(el.getAttribute("data-slot")), l: r.left, t: r.top, w: r.width, h: r.height, scale: m.a, dragging: el.hasAttribute("data-pane-dragging") };
      })
      .sort((a, b) => a.slot - b.slot),
  );
const boxOf = (p, sel) =>
  p.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { l: r.left, t: r.top, w: r.width, h: r.height, text: el.textContent };
  }, sel);

/** Press the sixth pane's grip and move (in steps, as a hand does) to `to`; the button stays down. */
const dragSixthTo = async (p, to) => {
  const grip = await boxOf(p, ".lc-grid > [data-slot='6'] [data-pane-grip]");
  if (!grip) throw new Error("b224: the sixth pane has no grip");
  await p.mouse.move(grip.l + grip.w / 2, grip.t + grip.h / 2);
  await p.mouse.down();
  await p.mouse.move(grip.l + grip.w / 2 + 12, grip.t + grip.h / 2 + 8, { steps: 3 });
  await p.mouse.move(to.x, to.y, { steps: 12 });
  await settle(p, 400); // the lift and the 120 ms fade are over
};

const same = (a, b) => Math.abs(a.l - b.l) < 0.6 && Math.abs(a.t - b.t) < 0.6 && Math.abs(a.w - b.w) < 0.6 && Math.abs(a.h - b.h) < 0.6;

/** The card: 42 % of its home size, its corner at pointer + (14, 16); every other pane untouched. */
const checkCard = (before, during, ptr, tag) => {
  const home = before[5], card = during.find((t) => t.id === home.id);
  if (!card?.dragging) throw new Error(`${tag}: the sixth pane is not a card: ${JSON.stringify(card)}`);
  if (Math.abs(card.scale - 0.42) > 0.005) throw new Error(`${tag}: the card's scale is ${card.scale}, not 0.42`);
  if (Math.abs(card.w - home.w * 0.42) > 1.5) throw new Error(`${tag}: the card is ${card.w} wide, not 42 % of ${home.w}`);
  if (Math.abs(card.l - (ptr.x + 14)) > 1.5 || Math.abs(card.t - (ptr.y + 16)) > 1.5) throw new Error(`${tag}: the card's corner ${card.l},${card.t} is not pointer + (14, 16) = ${ptr.x + 14},${ptr.y + 16}`);
  for (const t of before.slice(0, 5)) {
    const now = during.find((d) => d.id === t.id);
    if (!now || !same(t, now) || now.slot !== t.slot) throw new Error(`${tag}: pane ${t.slot} moved before the drop: ${JSON.stringify({ t, now })}`);
  }
};

const gapOf = (before) => {
  const [a, b] = before;
  return { x: (a.l + a.w + b.l) / 2, y: a.t + a.h / 2, row: { t: a.t, h: Math.min(a.h, b.h) }, a, b };
};

for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`b224-insert-${theme}`, {
    width: W, height: H, theme, platform, extraInit: USAGE,
    drive: async (p) => {
      await sixPanes(p);
      const before = await tiles(p);
      if (before.length !== 6) throw new Error(`b224: setup has ${before.length} panes, not 6`);
      const gap = gapOf(before);
      await dragSixthTo(p, gap);
      const during = await tiles(p);
      checkCard(before, during, gap, "b224-insert");
      const ghost = await boxOf(p, "[data-testid='drop-ghost']");
      console.log(`    b224 insert ${theme}: ${JSON.stringify({ gap: { x: gap.x, row: gap.row }, ghost })}`);
      if (!ghost) throw new Error("b224-insert: no ghost card in the gap");
      if (await boxOf(p, "[data-testid='drop-swap']")) throw new Error("b224-insert: a swap overlay is drawn over the gap");
      if (Math.abs(ghost.w - 18) > 0.6) throw new Error(`b224-insert: the ghost is ${ghost.w} px wide, not 18`);
      if (Math.abs(ghost.l + ghost.w / 2 - gap.x) > 1) throw new Error(`b224-insert: the ghost is not centred on the gap line ${gap.x}: ${JSON.stringify(ghost)}`);
      if (ghost.l < gap.a.l + gap.a.w - 9 || ghost.l + ghost.w > gap.b.l + 9) throw new Error("b224-insert: the ghost reaches out of the gap into a pane's body");
      if (Math.abs(ghost.h - gap.row.h * 0.62) > 1) throw new Error(`b224-insert: the ghost is ${ghost.h} high, not 62 % of the row's ${gap.row.h}`);
      if (Math.abs(ghost.t + ghost.h / 2 - (gap.row.t + gap.row.h / 2)) > 1) throw new Error("b224-insert: the ghost is not centred on the row");
      // the button stays down: the shot shows the drag
    },
  });

  await step(`b224-swap-${theme}`, {
    width: W, height: H, theme, platform, extraInit: USAGE,
    drive: async (p) => {
      await sixPanes(p);
      const before = await tiles(p);
      const five = before[4];
      const ptr = { x: five.l + five.w / 2, y: five.t + five.h / 2 };
      await dragSixthTo(p, ptr);
      checkCard(before, await tiles(p), ptr, "b224-swap");
      const swap = await boxOf(p, "[data-testid='drop-swap']");
      const label = await boxOf(p, "[data-testid='drop-swap'] .lc-drop-swap__label");
      console.log(`    b224 swap ${theme}: ${JSON.stringify({ five, swap, label })}`);
      if (!swap || !same(swap, five)) throw new Error(`b224-swap: the overlay does not cover place 5: ${JSON.stringify(swap)}`);
      if (await boxOf(p, "[data-testid='drop-ghost']")) throw new Error("b224-swap: a ghost card is drawn over a pane's middle");
      if (!label || label.text !== "⇄ Swap") throw new Error(`b224-swap: no "Swap" label: ${JSON.stringify(label)}`);
      if (Math.abs(label.l + label.w / 2 - (five.l + five.w / 2)) > 1) throw new Error("b224-swap: the label is not centred horizontally");
      if (label.t < five.t || label.t + label.h > five.t + five.h / 3 + label.h) throw new Error("b224-swap: the label is not in the pane's upper third");
    },
  });

  // SPEC 6: Esc mid-drag - the card goes home in 180 ms, the order unchanged. The return is held
  // 70 ms in from the moment it is made (the pane between the card and home), not after a wait: on a
  // slow machine 70 ms of waiting found it before its first frame or already over. The end of it is
  // checked by moving the same animation to its end and back.
  await step(`b224-cancel-${theme}`, {
    width: W, height: H, theme, platform, extraInit: USAGE,
    drive: async (p) => {
      await sixPanes(p);
      const before = await tiles(p);
      const gap = gapOf(before);
      await dragSixthTo(p, gap);
      const card = (await tiles(p))[5];
      const id = before[5].id;
      await p.evaluate((tab) => {
        const el = document.querySelector(`.lc-grid > [data-grid-tab='${tab}']`);
        window.__b224return = false;
        el.animate = (...args) => {
          const a = Element.prototype.animate.apply(el, args);
          a.pause();
          a.currentTime = 70;
          window.__b224return = true;
          return a;
        };
      }, id);
      await p.keyboard.press("Escape");
      await p.waitForFunction(() => window.__b224return, null, { timeout: 5000 }).catch(() => {});
      const ret = await p.evaluate((tab) => {
        const el = document.querySelector(`.lc-grid > [data-grid-tab='${tab}']`);
        const own = el.getAnimations().filter((a) => a.constructor.name === "Animation");
        const box = () => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; };
        const mid = { ...box(), t0: own[0]?.currentTime ?? null, n: own.length };
        own.forEach((a) => { a.currentTime = 180; });
        const end = box();
        own.forEach((a) => { a.currentTime = mid.t0; }); // back to the paused middle for the shot
        return { mid, end };
      }, id);
      const after = await tiles(p);
      console.log(`    b224 cancel ${theme}: ${JSON.stringify({ card: { l: card.l, t: card.t, w: card.w }, home: before[5], ret })}`);
      if (ret.mid.n !== 1) throw new Error(`b224-cancel: ${ret.mid.n} return animations on the pane, not 1`);
      const home = before[5];
      if (!(ret.mid.w > card.w + 2 && ret.mid.w < home.w - 2)) throw new Error(`b224-cancel: 70 ms in, the pane is not between the card (${card.w}) and home (${home.w}) in size: ${ret.mid.w}`);
      if (!(ret.mid.l > Math.min(card.l, home.l) && ret.mid.l < Math.max(card.l, home.l))) throw new Error(`b224-cancel: 70 ms in, the pane is not on its way home: ${JSON.stringify(ret.mid)}`);
      if (!same(ret.end, home)) throw new Error(`b224-cancel: at the return's end the pane is not home: ${JSON.stringify(ret.end)}`);
      if (JSON.stringify(after.map((t) => t.id)) !== JSON.stringify(before.map((t) => t.id))) throw new Error(`b224-cancel: the order changed: ${after.map((t) => t.id)}`);
      if (await boxOf(p, "[data-testid='drop-ghost'], [data-testid='drop-swap']")) throw new Error("b224-cancel: an affordance is left after Esc");
      await p.mouse.up();
    },
  });

  await step(`b224-after-insert-${theme}`, {
    width: W, height: H, theme, platform, extraInit: USAGE,
    drive: async (p) => {
      await sixPanes(p);
      const before = await tiles(p);
      const gap = gapOf(before);
      await dragSixthTo(p, gap);
      await p.mouse.up();
      await settle(p, 800); // the FLIP (180 ms) has landed
      const after = await tiles(p);
      const want = [0, 5, 1, 2, 3, 4].map((i) => before[i].id);
      console.log(`    b224 after-insert ${theme}: ${JSON.stringify(after.map((t) => t.id))}`);
      if (JSON.stringify(after.map((t) => t.id)) !== JSON.stringify(want)) throw new Error(`b224-after-insert: the order is ${after.map((t) => t.id)}, not ${want}`);
      for (const [i, t] of after.entries()) {
        if (t.dragging || Math.abs(t.scale - 1) > 0.001) throw new Error(`b224-after-insert: place ${i + 1} is still transformed: ${JSON.stringify(t)}`);
        if (!same(t, before[i])) throw new Error(`b224-after-insert: place ${i + 1} is not in the grid's place ${i + 1}: ${JSON.stringify({ t, slot: before[i] })}`);
      }
      if (await boxOf(p, "[data-testid='drop-ghost'], [data-testid='drop-swap']")) throw new Error("b224-after-insert: an affordance is left after the drop");
    },
  });
}
