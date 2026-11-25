// Gate states: B194, the Windows caption buttons in a notch cut out of the top-right pane (owner
// pick A, 2026-10-14; mockup docs/redesign/b194/mockups.html). His PC window is 2048 x 1112.
import { convo, sid, SUBAGENTS, B14_BG_START } from "../fixtures.mjs";
import { step, spawnAgent, spawnAndStream, settle } from "../harness.mjs";

const threePanes = async (p) => {
  await spawnAndStream([...convo.slice(0, 4), ...B14_BG_START], sid)(p);
  await spawnAgent(p, "beta");
  await spawnAgent(p, "sandbox");
  await settle(p, 900);
};

/** The notch and the top-right pane, measured. */
const corner = (p) => p.evaluate(() => {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom) }; };
  const cap = document.querySelector("[data-testid='window-caption-buttons']");
  const pane = document.querySelector(".lc-grid .lc-pane[data-corner~='tr']");
  const last = pane ? [...pane.querySelectorAll(".lc-pane-header-row1 button")].pop() : null;
  const cs = cap ? getComputedStyle(cap) : null;
  return { cap: r(cap), pane: r(pane), last: r(last), bg: cs?.backgroundColor, edge: cs?.borderLeftWidth, under: cs?.borderBottomWidth, drag: cap?.hasAttribute("data-tauri-drag-region") ?? false };
});

/** A notch: on the pane's top and right edge, the window's ground behind it, an edge round it, and
 *  the pane's own last control clear of it. */
const assertNotch = (g, tag) => {
  if (!g.cap || !g.pane) throw new Error(`${tag}: no caption buttons or no top-right pane: ${JSON.stringify(g)}`);
  if (g.cap.t !== g.pane.t || g.cap.r !== g.pane.r) throw new Error(`${tag}: the notch is not in the pane's corner: ${JSON.stringify(g)}`);
  if (/rgba\(0, 0, 0, 0\)|transparent/.test(g.bg ?? "") || g.edge !== "1px" || g.under !== "1px") throw new Error(`${tag}: the notch has no ground or no edge: ${JSON.stringify(g)}`);
  if (!g.last || g.cap.l - g.last.r < 14) throw new Error(`${tag}: the pane's last control (${g.last?.r}) is not clear of the notch (${g.cap.l})`);
  if (!g.drag) throw new Error(`${tag}: the notch does not drag the window`);
};

for (const theme of ["dark", "light"]) {
  await step(`194-caption-notch-${theme}`, {
    width: 2048, height: 1112, theme, platform: "win", extraInit: SUBAGENTS,
    drive: async (p) => { await threePanes(p); assertNotch(await corner(p), `194 ${theme}`); },
  });
}
// the window's close lit red: one ×, clearly the window's
await step("194-caption-notch-hover-close-dark", {
  width: 2048, height: 1112, platform: "win", extraInit: SUBAGENTS,
  drive: async (p) => { await threePanes(p); await p.hover("[data-testid='window-caption-buttons'] .is-close"); await settle(p, 300); },
});
// a narrow window: the crumb gives way, the controls stay clear of the notch
await step("194-caption-notch-narrow-dark", {
  width: 1280, height: 800, platform: "win", extraInit: SUBAGENTS,
  drive: async (p) => { await threePanes(p); assertNotch(await corner(p), "194 narrow"); },
});
// no pane in the corner (the empty launcher): plain caption buttons, no notch drawn over nothing
await step("194-caption-no-pane-dark", {
  width: 2048, height: 1112, platform: "win",
  drive: async (p) => {
    const g = await corner(p);
    if (g.pane) throw new Error("194 no pane: a pane is open");
    if (!g.cap || g.edge !== "0px" || !/rgba\(0, 0, 0, 0\)|transparent/.test(g.bg ?? "")) throw new Error(`194 no pane: a notch is drawn with no pane under it: ${JSON.stringify(g)}`);
  },
});

// B496 (report 2026-11-08-2121): the raw terminal docked into the top-right cell kept its header
// under the caption buttons; it makes room for them like a session pane's header.
for (const theme of ["dark", "light"]) {
  await step(`496-terminal-tile-corner-${theme}`, {
    width: 2048, height: 1112, theme, platform: "win",
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await p.evaluate((s) => window.dispatchEvent(new CustomEvent("lc-open-debug-terminal", { detail: { sessionId: s } })), sid);
      await settle(p, 900);
      const g = await p.evaluate(() => {
        const cap = document.querySelector("[data-testid='window-caption-buttons']")?.getBoundingClientRect();
        const tile = document.querySelector("[data-testid='terminal-tile'][data-corner~='tr']");
        const last = tile ? [...tile.querySelectorAll("[data-testid='terminal-tile-header'] button")].pop()?.getBoundingClientRect() : null;
        return { cap: cap && Math.round(cap.left), last: last && Math.round(last.right), tile: Boolean(tile) };
      });
      if (!g.tile) throw new Error(`496: no terminal tile in the top-right corner: ${JSON.stringify(g)}`);
      if (!g.cap || !g.last || g.cap - g.last < 14) throw new Error(`496: the tile's last control (${g.last}) is not clear of the caption buttons (${g.cap})`);
    },
  });
}
