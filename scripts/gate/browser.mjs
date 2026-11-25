// The Chromium-family browser the gate drives: a local install first, never a download.
import { join } from "node:path";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { LAUNCHER, arg } from "./env.mjs";

// s829 — Playwright comes from the launcher's own dependencies (`playwright`, then `playwright-core`,
// which is in devDependencies and is what `e2e/smoke.mjs` already uses). When neither loads, the
// failure SAYS what to do instead of dying with a raw MODULE_NOT_FOUND stack.
function loadChromium() {
  const attempts = [
    { from: join(LAUNCHER, "package.json"), mod: "playwright" },
    { from: join(LAUNCHER, "package.json"), mod: "playwright-core" },
  ];
  const failures = [];
  for (const { from, mod } of attempts) {
    try {
      const { chromium } = createRequire(from)(mod);
      if (chromium) return chromium;
    } catch (err) {
      failures.push(`  ${mod} from ${from}: ${err?.code ?? String(err)}`);
    }
  }
  console.error(
    "render-audit: no usable Playwright.\n" +
      failures.join("\n") +
      "\n\nFix, in order of preference:\n" +
      `  1. --chrome <path> or LC_CHROME=<path>: reuse a Chrome/Edge already on this machine\n` +
      `  2. npm i -D playwright && npx playwright install chromium   (in ${LAUNCHER})\n` +
      "Note that `playwright-core` alone ships NO browser: it can attach to one (e2e/smoke.mjs) but\n" +
      "cannot launch a headless Chromium for this gate.",
  );
  process.exit(3);
}

const chromium = loadChromium();

/** Common install locations of a Chromium-family browser, per platform. */
const LOCAL_BROWSERS = {
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  ],
  linux: [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/microsoft-edge",
    "/snap/bin/chromium",
  ],
  win32: [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ],
};

/**
 * Returns `{ executablePath }` for the browser to drive, or null to let Playwright use a browser it
 * has ALREADY downloaded. Never triggers a download: `chromium.launch()` fails rather than fetching.
 */
function resolveBrowser() {
  const explicit = arg("chrome", null) ?? process.env.LC_CHROME ?? null;
  if (explicit) {
    if (!existsSync(explicit)) {
      console.error(
        `render-audit: no browser at ${explicit}\n` +
          "  (from " +
          (arg("chrome", null) ? "--chrome" : "LC_CHROME") +
          "). Point it at a Chrome/Chromium/Edge executable, or drop the flag to auto-detect.",
      );
      process.exit(3);
    }
    return { executablePath: explicit, why: `explicit: ${explicit}` };
  }
  for (const cand of LOCAL_BROWSERS[process.platform] ?? []) {
    if (existsSync(cand)) return { executablePath: cand, why: `local browser: ${cand}` };
  }
  return { executablePath: undefined, why: "Playwright's own browser (if already installed)" };
}

// s829 — a missing BROWSER is a different failure from a missing package, and it used to surface as
// an uncaught exception with a stack. Playwright's own message is good; what it lacks is which
// command this repo expects.
const BROWSER = resolveBrowser();

console.log(`render-audit: browser → ${BROWSER.why}`);

export let browser;

try {
  browser = await chromium.launch(
    BROWSER.executablePath ? { executablePath: BROWSER.executablePath } : {},
  );
} catch (err) {
  console.error(
    `render-audit: could not launch a browser (${BROWSER.why}).\n${String(err).split("\n")[0]}\n\n` +
      "This gate renders the built bundle in a Chromium-family browser. Pick ONE fix:\n" +
      "  1. Reuse a browser you already have (no download):\n" +
      "       node scripts/render-audit.mjs --chrome '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'\n" +
      "     or export LC_CHROME=<path to chrome/chromium/msedge>\n" +
      "  2. Let Playwright fetch its own (~94 MB, once):  npx playwright install chromium\n" +
      "`playwright-core` ships NO browser by design — it drives one that already exists. This gate\n" +
      "never downloads anything on its own; it fails here instead.",
  );
  process.exit(3);
}
