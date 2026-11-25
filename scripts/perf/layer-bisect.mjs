// B409: a minimal page outside the app that reproduces the conversation scroller's layer avalanche
// (Chromium promotes every Virtuoso row and every positioned child to its own "Overlap" layer when
// the scroller carries `will-change: scroll-position` at device scale factor 1). Each VARIANT below
// switches one feature of the scroller / row markup off; the composited layer count per variant says
// which feature makes the rows overlap-promoted.
//   node scripts/perf/layer-bisect.mjs [--dsf 2] [--only <variant,...>] [--rows 300]
//
// FINDINGS (2026-11-01, Chrome 142, 300 rows x 4 panes, 2048x1112):
//   base 148 layers (136 Overlap) at dsf 1; 16 at dsf 2; 8 without the will-change hint.
//   no-gutter 16 · no-scrollerBg 148 · no-gutter-no-scrollerBg 148 · fix-colBg 16 · fix-rowBg 148 ·
//   fix-bubbleAlpha 16 · no-containPaint 152 · no-positioned 132 · no-containPaint-no-positioned 16 ·
//   no-clipMargin / no-timestamp / no-spinner / no-column / no-listRelative: 148 (not the cause).
//   Mechanism: at dsf 1 Chromium strongly prefers LCD text. A paint chunk whose text sits on a
//   known-opaque fill (the user bubble; every row is a chunk through `contain: paint`, every
//   positioned child another) may only merge into a layer that is fully opaque. The scroller's own
//   background does not make the scrolling-contents layer opaque while `scrollbar-gutter: stable`
//   keeps it in the container layer (and the app's working panes paint the transcript transparent on
//   purpose). The bubble row therefore gets its own layer; every following row overlaps it (the
//   `overflow-clip-margin` extends its bounds into the next row) and gets one too, whatever its own
//   fill. At dsf 2 LCD text is off the table and everything merges.
//   The fix that holds in the app (PERFW_CSS A/B in scripts/perf/window.mjs: 310 -> 35 layers):
//   the bubble's fill 1 % short of opaque (fix-bubbleAlpha), so no chunk has LCD text to protect.
//   An opaque block inside the scroller (fix-colBg) works on this page but did NOT in the app.
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
// The same browser the gate drives (scripts/gate/browser.mjs): a local Chromium-family install
// first (LC_CHROME / --chrome), Playwright's own only when it is already there; never a download.
const LOCAL_BROWSERS = {
  darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
  linux: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"],
  win32: ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"],
};
const executablePath = arg("chrome", process.env.LC_CHROME) ?? (LOCAL_BROWSERS[process.platform] ?? []).find((p) => existsSync(p));
const DSF = Number(arg("dsf", "1")) || 1;
const ROWS = Number(arg("rows", "300")) || 300;
const ONLY = arg("only", "")?.split(",").filter(Boolean) ?? [];

// The features of the real markup (StreamView.tsx, styles.css T1827 / B164 / T604, Messages.tsx).
const BASE = {
  willChange: true,       // the scroller's `will-change: scroll-position`
  gutter: true,           // `scrollbar-gutter: stable`
  scrollerBg: true,       // the scroller's own opaque background
  padding: true,          // the scroller's padding
  containPaint: true,     // rows: `contain: paint`
  clipMargin: true,       // rows: `overflow-clip-margin: 24px`
  listRelative: true,     // Virtuoso's list wrapper: `position: relative`
  bubbleRelative: true,   // the user bubble: `position: relative`
  timestamp: true,        // the hover timestamp: `position: absolute; top: 100%` (hangs below the row)
  copyBtn: true,          // the copy controls: `position: absolute; z-index: 2`
  spinner: true,          // an animated asterisk (transform + opacity) in the footer
  column: true,           // the content column: `container-type: inline-size` (layout containment)
  // candidate fixes (off in the base)
  colBg: false,           // an opaque background on the content column (inside the scroller)
  listBg: false,          // an opaque background on Virtuoso's list wrapper
  rowBg: false,           // an opaque background on every row
  overflowScroll: false,  // `overflow-y: scroll` in place of the stable gutter
  bubbleAlpha: false,     // the user bubble's fill 99 % opaque (the fix shipped in UserTextMessage)
};

const VARIANTS = {
  base: {},
  "no-willChange": { willChange: false },
  "no-gutter": { gutter: false },
  "no-scrollerBg": { scrollerBg: false },
  "no-padding": { padding: false },
  "no-containPaint": { containPaint: false },
  "no-clipMargin": { clipMargin: false },
  "no-listRelative": { listRelative: false },
  "no-bubbleRelative": { bubbleRelative: false },
  "no-timestamp": { timestamp: false },
  "no-copyBtn": { copyBtn: false },
  "no-spinner": { spinner: false },
  "no-column": { column: false },
  "no-positioned": { bubbleRelative: false, timestamp: false, copyBtn: false },
  "no-containPaint-no-positioned": { containPaint: false, bubbleRelative: false, timestamp: false, copyBtn: false },
  "no-gutter-no-scrollerBg": { gutter: false, scrollerBg: false },
  "fix-colBg": { colBg: true },
  "fix-listBg": { listBg: true },
  "fix-rowBg": { rowBg: true },
  "fix-overflowScroll": { gutter: false, overflowScroll: true },
  "fix-bubbleAlpha": { bubbleAlpha: true },
};

const html = (f) => `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; height: 100%; background: #1a1b1f; color: #ddd; font: 13px/1.55 system-ui; }
  .app { display: flex; height: 100vh; }
  .pane { flex: 1; display: flex; flex-direction: column; min-width: 0; }
  .scroller {
    flex: 1; min-height: 0; overflow-y: ${f.overflowScroll ? "scroll" : "auto"}; overflow-x: hidden; overflow-anchor: none;
    ${f.padding ? "padding: 12px 18px 8px 18px;" : ""}
    ${f.gutter ? "scrollbar-gutter: stable;" : ""}
    ${f.scrollerBg ? "background: #1a1b1f;" : ""}
    ${f.willChange ? "will-change: scroll-position;" : ""}
  }
  .col { box-sizing: border-box; width: 100%; max-width: 836px; margin: 0 auto; padding: 0 18px; display: flex; flex-direction: column; min-width: 0; ${f.column ? "container: lc-col / inline-size;" : ""} ${f.colBg ? "background: #1a1b1f;" : ""} }
  .list { ${f.listRelative ? "position: relative;" : ""} box-sizing: border-box; padding-top: 0; padding-bottom: 0; ${f.listBg ? "background: #1a1b1f;" : ""} }
  ${f.rowBg ? "[data-index] { background: #1a1b1f; }" : ""}
  @supports (overflow-clip-margin: 1px) {
    [data-index] { ${f.containPaint ? "contain: paint;" : ""} ${f.clipMargin ? "overflow-clip-margin: 24px;" : ""} overflow-anchor: none; }
  }
  .row { padding-bottom: 12px; }
  .user { ${f.bubbleRelative ? "position: relative;" : ""} margin-left: auto; width: fit-content; max-width: 80%; padding: 8px 12px; background: ${f.bubbleAlpha ? "color-mix(in srgb, #2a3d6e 99%, transparent)" : "#2a3d6e"}; border-radius: 10px; }
  .time { ${f.timestamp ? "position: absolute; top: 100%; right: 4px;" : "display: inline-block;"} margin-top: 2px; font-size: 11px; color: #888; white-space: nowrap; opacity: 0; transition: opacity .12s ease; pointer-events: none; }
  .user:hover .time { opacity: .85; }
  .assistant { position: relative; max-width: 100%; }
  .copy { ${f.copyBtn ? "position: absolute; right: 4px; bottom: -2px; z-index: 2;" : "display: inline-flex;"} display: inline-flex; gap: 2px; padding: 2px; border: 1px solid #555; border-radius: 7px; background: #222; opacity: 0; pointer-events: none; transition: opacity .12s ease; }
  .assistant:hover .copy { opacity: 1; pointer-events: auto; }
  .chip { width: 24px; height: 22px; border: 0; background: transparent; }
  .spin { display: inline-block; ${f.spinner ? "animation: pulse 1.4s ease-in-out infinite;" : ""} }
  @keyframes pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: .4; transform: scale(.92); } }
</style></head><body><div class="app">${[0, 1, 2, 3].map(() => `<div class="pane"><div class="scroller" data-testid="transcript"><div class="col"><div class="list">
${Array.from({ length: ROWS }, (_, i) => i % 3 === 0
  ? `<div data-index="${i}" class="row"><div class="user">user message ${i} with a few words<span class="time">2 min ago</span></div></div>`
  : `<div data-index="${i}" class="row"><div class="assistant">assistant reply ${i}: some text that wraps over a line or two in the pane, enough to look like a paragraph.<div class="copy"><button class="chip"></button><button class="chip"></button></div></div></div>`).join("\n")}
<div class="row"><span class="spin">*</span> Working...</div>
</div></div></div></div>`).join("")}</div></body></html>`;

const browser = await chromium.launch(executablePath ? { executablePath } : {});
console.log(`layer-bisect: dsf ${DSF}, ${ROWS} rows x 4 panes, browser ${executablePath ?? "playwright's own"}`);
const results = [];
try {
  for (const [name, over] of Object.entries(VARIANTS)) {
    if (ONLY.length && !ONLY.includes(name)) continue;
    const f = { ...BASE, ...over };
    const ctx = await browser.newContext({ viewport: { width: 2048, height: 1112 }, deviceScaleFactor: DSF });
    const page = await ctx.newPage();
    await page.setContent(html(f));
    await page.evaluate(() => { for (const s of document.querySelectorAll(".scroller")) s.scrollTop = s.scrollHeight; });
    await page.waitForTimeout(300);
    const cdp = await ctx.newCDPSession(page);
    let tree = null;
    cdp.on("LayerTree.layerTreeDidChange", (ev) => { tree = ev.layers ?? tree; });
    await cdp.send("LayerTree.enable");
    // a static page commits nothing after enable: nudge a frame so the tree is reported
    await page.evaluate(() => new Promise((res) => { for (const s of document.querySelectorAll(".scroller")) s.scrollTop -= 1; requestAnimationFrame(() => requestAnimationFrame(res)); }));
    await page.waitForTimeout(600);
    const groups = new Map();
    for (const l of tree ?? []) {
      let ids = [];
      try { ({ compositingReasonIds: ids } = await cdp.send("LayerTree.compositingReasons", { layerId: l.layerId })); } catch { continue; }
      const key = (ids ?? []).sort().join("+") || "(none)";
      groups.set(key, (groups.get(key) ?? 0) + 1);
    }
    await cdp.send("LayerTree.disable");
    const total = tree?.length ?? 0;
    const line = `${name.padEnd(32)} ${String(total).padStart(4)} layers  ${[...groups.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}:${n}`).join("  ")}`;
    console.log(line);
    results.push({ name, total, groups: Object.fromEntries(groups) });
    await ctx.close();
  }
} finally {
  await browser.close();
}
