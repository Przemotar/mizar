// s836 point 7 / F1 — MEASURE why the empty-state project cards render dark on the light theme,
// instead of guessing at a token. Boots the built `dist` under the same kind of Tauri mock the
// render gate uses, forces the light theme the way the gate does, and prints the COMPUTED colours
// of the card plus the theme state of <html>.
//
// Usage: npx vite build && node scripts/probe-empty-card.mjs

import { chromium } from "playwright-core";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

const server = createServer(async (req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  const file = path === "/" ? "/index.html" : path;
  try {
    const body = await readFile(join(DIST, file));
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(await readFile(join(DIST, "index.html")));
  }
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;

// The mock is the GATE'S OWN, read out of scripts/render-audit.mjs at run time - a copy would
// drift, and the whole point is to measure the page the gate photographs.
const auditSrc = await readFile(join(ROOT, "scripts", "render-audit.mjs"), "utf8");
const MOCK = auditSrc.slice(
  auditSrc.indexOf("const MOCK = `") + "const MOCK = `".length,
  auditSrc.indexOf("`;", auditSrc.indexOf("const MOCK = `")),
);

const browser = await chromium.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
});
// Two configurations, because the picture in the gate's light shot is NOT the picture a
// consistent light theme produces:
//   MODE=clean (default) - stored variant light-stone, window theme light: a consistent light app.
//   MODE=gate            - exactly what `pnpm gate` does for 02-empty-light: nothing stored for the
//                          variant (so BOOT applies dark-stone), the window theme answers "dark",
//                          and the `.dark` class is stripped afterwards.
const MODE = process.env.PROBE_MODE === "gate" ? "gate" : "clean";
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
await ctx.addInitScript(MOCK);
await ctx.addInitScript(`
  window.localStorage.setItem("theme", "light");
  ${MODE === "clean" ? 'window.localStorage.setItem("cl-theme-variant-v1", "light-stone");' : ""}
  window.localStorage.setItem("cl-onboarding-dismissed-v1", "true");
`);
const page = await ctx.newPage();
await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: "networkidle" });
await page.waitForTimeout(900);
// The gate forces the class to match the requested theme before it photographs; do the same, so
// the measurement describes the picture in screenshots/render-audit/02-empty-light.png.
await page.evaluate(() => document.documentElement.classList.remove("dark"));
// Does anything re-apply dark AFTER the gate strips the class? Sample the same facts over time.
const timeline = [];
for (const wait of [0, 200, 1000, 2500]) {
  await page.waitForTimeout(wait);
  timeline.push(
    await page.evaluate(() => {
      const card = document.querySelector(".lc-empty-card");
      return {
        cls: document.documentElement.className,
        variant: document.documentElement.getAttribute("data-theme-variant"),
        cardBg: card ? getComputedStyle(card).backgroundColor : null,
      };
    }),
  );
}
console.log("TIMELINE", JSON.stringify(timeline));

const out = await page.evaluate(() => {
  const html = document.documentElement;
  const card = document.querySelector(".lc-empty-card");
  const cs = card ? getComputedStyle(card) : null;
  const name = card?.querySelector(".name");
  const rootCs = getComputedStyle(html);
  return {
    htmlClass: html.className,
    variantAttr: html.getAttribute("data-theme-variant"),
    storedTheme: window.localStorage.getItem("theme"),
    storedVariant: window.localStorage.getItem("cl-theme-variant-v1"),
    rootBgBase: rootCs.getPropertyValue("--bg-base").trim(),
    rootFgPrimary: rootCs.getPropertyValue("--fg-primary").trim(),
    cardFound: !!card,
    cardBg: cs?.backgroundColor,
    cardColor: cs?.color,
    cardBgBaseVar: cs?.getPropertyValue("--bg-base").trim(),
    nameColor: name ? getComputedStyle(name).color : null,
    pageBg: getComputedStyle(document.body).backgroundColor,
    emptyBg: (() => {
      const e = document.querySelector(".lc-empty");
      return e ? getComputedStyle(e).backgroundColor : null;
    })(),
  };
});
console.log(JSON.stringify({ mode: MODE, ...out }, null, 2));
await browser.close();
server.close();
