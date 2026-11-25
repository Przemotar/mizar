// Gate states: B240 - a top-row pane's grip and title on Windows (owner report 2026-10-19: "the
// sessions in the top panel - I cannot grab them by the handle to move their windows").
// The top row's header drags the window (B155, B213), drawn as `-webkit-app-region: drag`. On
// Windows WebView2 honours that region (wry turns on IsNonClientRegionSupportEnabled), so every
// child inside it belongs to the window drag unless it says `no-drag`: the press on the grip went to
// the OS, the pane never saw it. macOS WKWebView ignores the property, which is why the Mac worked.
// Chromium in the gate does not act on the region either, so the state checks what WebView2 reads:
// the region each control resolves to (its own value, else the nearest ancestor's).
import { convo, sid } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle } from "../harness.mjs";

const threePanes = async (p) => {
  await spawnAndStream(convo.slice(0, 4), sid)(p);
  await spawnAgent(p, "beta");
  await spawnAgent(p, "sandbox");
  await settle(p, 900);
};

/** For each top-row pane: the region its grip, its title and its empty header row resolve to. */
const regions = (p) =>
  p.evaluate(() => {
    const region = (el) => {
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
        const v = getComputedStyle(n).getPropertyValue("-webkit-app-region").trim() || getComputedStyle(n).getPropertyValue("app-region").trim();
        if (v === "drag" || v === "no-drag") return v;
      }
      return "none";
    };
    return [...document.querySelectorAll(".lc-grid .lc-pane")]
      .filter((pane) => pane.querySelector(".lc-pane-header-row1[data-tauri-drag-region]"))
      .map((pane) => ({
        corner: pane.getAttribute("data-corner"),
        row: region(pane.querySelector(".lc-pane-header-row1")),
        grip: pane.querySelector("[data-pane-grip]") ? region(pane.querySelector("[data-pane-grip]")) : "missing",
        gripIcon: pane.querySelector("[data-pane-grip] svg") ? region(pane.querySelector("[data-pane-grip] svg")) : "missing",
        title: pane.querySelector(".session-title") ? region(pane.querySelector(".session-title")) : "missing",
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
        if (t.grip !== "no-drag" || t.gripIcon !== "no-drag") throw new Error(`b240: the grip belongs to the window drag, a press never reaches the pane: ${JSON.stringify(t)}`);
        if (t.title !== "no-drag") throw new Error(`b240: the title belongs to the window drag, a double-click maximises the window instead of renaming: ${JSON.stringify(t)}`);
      }
    },
  });
}
