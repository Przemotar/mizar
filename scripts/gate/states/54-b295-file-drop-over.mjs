// Gate states: B295 (owner 2026-10-23: "when I drag a file onto a session's input box, or onto the
// session window at all, it gets added as an attachment"). The drop has attached files since
// 0.1.33 (R19) but drew nothing. Now a file drag over the window marks the composer of the pane
// under the cursor: a dashed ring-coloured box with "Drop to attach"; over no pane, the focused one.
//   b295-drop-over-*   two panes at his width, a synthetic dragover carrying a File over the SECOND
//                      pane's composer: the target is drawn on that composer only (the first pane,
//                      the focused one, has none)
// The pane drag-swap (20-b224-pane-drop) carries no files and must stay untouched: checked here too.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle } from "../harness.mjs";
import { emit } from "../helpers.mjs";

const W = 2048, H = 1112;

const fail = (what, data) => {
  throw new Error(`b295: ${what}: ${JSON.stringify(data)}`);
};

/** In-page: dispatch a dragover with `files` (a File when withFile) at the composer of pane `n`. */
const dragOverPane = (p, n, withFile) =>
  p.evaluate(
    ([n, withFile]) => {
      const pane = document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")[n - 1];
      const box = pane?.querySelector(".lc-pane-input");
      if (!box) return null;
      const r = box.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const dt = new DataTransfer();
      if (withFile) dt.items.add(new File(["x"], "shot.png", { type: "image/png" }));
      else dt.setData("text/plain", "pane");
      const ev = new DragEvent("dragover", { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt });
      (document.elementFromPoint(x, y) ?? box).dispatchEvent(ev);
      return { x, y, prevented: ev.defaultPrevented, under: document.elementFromPoint(x, y)?.closest("[data-pane-tab]")?.getAttribute("data-pane-tab") ?? null };
    },
    [n, withFile],
  );

/** The drawn targets: the pane each sits in, its box, its label, its border. */
const targets = (p) =>
  p.evaluate(() =>
    [...document.querySelectorAll("[data-testid='file-drop-target']")].map((el) => {
      const r = el.getBoundingClientRect();
      const box = el.closest(".lc-pane-input").getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        tab: el.closest("[data-pane-tab]")?.getAttribute("data-pane-tab") ?? null,
        l: r.left, t: r.top, w: r.width, h: r.height,
        box: { l: box.left, t: box.top, w: box.width, h: box.height },
        label: el.textContent, border: `${cs.borderTopStyle} ${cs.borderTopWidth}`,
      };
    }),
  );
const paneTabs = (p) =>
  p.evaluate(() => [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")].map((el) => el.getAttribute("data-pane-tab")));

for (const [theme, platform] of [["dark", "win"], ["light", "mac"]]) {
  await step(`b295-drop-over-${theme}`, {
    width: W, height: H, theme, platform,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await spawnAgent(p, "beta");
      await emit(p, "mock-sess-2", convo.slice(0, 4), 20);
      await settle(p, 800);
      const tabs = await paneTabs(p);
      if (tabs.length !== 2) fail("setup has not two panes", tabs);
      // a drag with no files (the pane swap's kind) draws nothing
      const plain = await dragOverPane(p, 2, false);
      await settle(p, 200);
      const plainTargets = await targets(p);
      if (plain?.prevented || plainTargets.length) fail("a drag carrying no files was claimed or drew a target", { plain, plainTargets });
      // a file over the second pane's composer
      const over = await dragOverPane(p, 2, true);
      await settle(p, 300);
      const drawn = await targets(p);
      console.log(`    b295 ${theme}: ${JSON.stringify({ tabs, over, drawn })}`);
      if (!over?.prevented) fail("the file drag was not accepted (dragover not prevented)", over);
      if (over.under !== tabs[1]) fail("the point is not over the second pane", { over, tabs });
      if (drawn.length !== 1 || drawn[0].tab !== tabs[1]) fail("the target is not on the second pane only", drawn);
      const d = drawn[0];
      if (d.label !== "Drop to attach") fail("no 'Drop to attach' label", d);
      if (!/dashed 2px/.test(d.border)) fail("the target is not a 2 px dashed box", d);
      if (d.l < d.box.l - 1 || d.l + d.w > d.box.l + d.box.w + 1 || d.t < d.box.t - 1 || d.t + d.h > d.box.t + d.box.h + 1) fail("the target reaches out of the composer", d);
      if (d.h < d.box.h * 0.6) fail("the target does not cover the composer", d);
    },
  });
}
