// Gate states: B240 - a top-row pane's grip and title on Windows (owner report 2026-10-19: "the
// sessions in the top panel - I cannot grab them by the handle to move their windows").
// The top row's header drags the window (B155, B213). Since B686 that is Tauri's drag script alone,
// on Windows as on the Mac: a press starts the drag only when the element under the pointer ITSELF
// carries `data-tauri-drag-region` (a double-click there maximises). No CSS `app-region` anywhere:
// WebView2 made a window of every rectangle of such a region and froze the app on focus changes.
// So the state checks what the script reads (the attribute on the press target) and that no
// element resolves to a CSS drag region (its own value, else the nearest ancestor's).
import { convo, sid } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle } from "../harness.mjs";

const threePanes = async (p) => {
  await spawnAndStream(convo.slice(0, 4), sid)(p);
  await spawnAgent(p, "beta");
  await spawnAgent(p, "sandbox");
  await settle(p, 900);
};

/** For each top-row pane: whether a press on its empty header row, its grip, its grip icon and its
 *  title starts the window drag (the attribute on that element itself), plus the CSS region left. */
const regions = (p) =>
  p.evaluate(() => {
    const drags = (el) => {
      if (!el) return "missing";
      const v = el.getAttribute("data-tauri-drag-region");
      return v !== null && v !== "false" ? "drag" : "page";
    };
    const cssRegion = [...document.querySelectorAll("*")].filter((n) => {
      const v = getComputedStyle(n).getPropertyValue("-webkit-app-region").trim() || getComputedStyle(n).getPropertyValue("app-region").trim();
      return v === "drag" || v === "no-drag";
    }).length;
    return [...document.querySelectorAll(".lc-grid .lc-pane")]
      .filter((pane) => pane.querySelector(".lc-pane-header-row1[data-tauri-drag-region]"))
      .map((pane) => ({
        corner: pane.getAttribute("data-corner"),
        row: drags(pane.querySelector(".lc-pane-header-row1")),
        grip: drags(pane.querySelector("[data-pane-grip]")),
        gripIcon: drags(pane.querySelector("[data-pane-grip] svg")),
        title: drags(pane.querySelector(".session-title")),
        cssRegion,
      }));
  });

for (const theme of ["dark", "light"]) {
  await step(`240-top-row-grip-win-${theme}`, {
    width: 2048, height: 1112, theme, platform: "win",
    drive: async (p) => {
      await threePanes(p);
      const top = await regions(p);
      if (!top.length) throw new Error("b240: no top-row pane drags the window");
      for (const t of top) {
        if (t.row !== "drag") throw new Error(`b240: the top row's header no longer drags the window: ${JSON.stringify(t)}`);
        if (t.grip !== "page" || t.gripIcon !== "page") throw new Error(`b240: a press on the grip starts the window drag, it never reaches the pane: ${JSON.stringify(t)}`);
        if (t.title !== "page") throw new Error(`b240: a press on the title starts the window drag, a double-click maximises the window instead of renaming: ${JSON.stringify(t)}`);
        if (t.cssRegion) throw new Error(`b686: ${t.cssRegion} element(s) carry a CSS app-region - WebView2 makes a window of each of its rectangles: ${JSON.stringify(t)}`);
      }
    },
  });
}
