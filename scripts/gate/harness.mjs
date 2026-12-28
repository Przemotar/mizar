// One state = a fresh browser context, the mock, a drive, a shot, a crash check and a contrast scan.
import { join } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { OUT, arg, ONLY, DARK_ONLY, LIST } from "./env.mjs";
import { browser } from "./browser.mjs";
import { URL_ } from "./server.mjs";
import { MOCK } from "./mock-ipc.mjs";
import { twinKey, withoutTwins } from "./twins.mjs";
import { readFileSync } from "node:fs";
import { dumpStyles } from "./style-dump.mjs";

/** B188: the overlay stylesheet of `--css <file>` (or RENDER_AUDIT_CSS), read once; null = none. */
const OVERLAY_CSS = (() => {
  const f = arg("css", null) ?? process.env.RENDER_AUDIT_CSS ?? null;
  return f ? readFileSync(f, "utf8") : null;
})();

// s605: WCAG contrast scan on visible text (a canvas colour resolver + the WCAG
// relative-luminance routine). The launcher render-audit checked ONLY crashes; visual-quality (illegible
// text) was unverified here. HARD fail =
// a normal-text style below 3:1 OR ≥8 styles below WCAG. Dark is the launcher's
// default theme → a hard fail there = illegible in normal use = a real defect.
async function scanContrast(page) {
  return page.evaluate(() => {
    const _cv = document.createElement("canvas");
    _cv.width = _cv.height = 1;
    const _ctx = _cv.getContext("2d", { willReadFrequently: true });
    const resolve = (str) => {
      if (!str) return null;
      _ctx.clearRect(0, 0, 1, 1);
      try { _ctx.fillStyle = "#000"; _ctx.fillStyle = str; } catch { return null; }
      _ctx.fillRect(0, 0, 1, 1);
      const d = _ctx.getImageData(0, 0, 1, 1).data;
      return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
    };
    const lum = ({ r, g, b }) => {
      const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const contrast = (a, b) => { const L1 = lum(a), L2 = lum(b); return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05); };
    const sampleBg = () => {
      const pts = [[innerWidth / 2, 40], [innerWidth / 2, innerHeight / 2], [Math.min(80, innerWidth / 4), innerHeight * 0.7]];
      for (const [x, y] of pts) { let el = document.elementFromPoint(x, y); while (el) { const bg = resolve(getComputedStyle(el).backgroundColor); if (bg && bg.a > 0.5) return bg; el = el.parentElement; } }
      return resolve(getComputedStyle(document.body).backgroundColor) || { r: 0, g: 0, b: 0, a: 1 };
    };
    const pageBg = sampleBg();
    const bgOf = (el) => { let n = el; while (n) { const bg = resolve(getComputedStyle(n).backgroundColor); if (bg && bg.a > 0.5) return bg; n = n.parentElement; } return pageBg; };
    const texts = Array.from(document.querySelectorAll("p,span,a,li,h1,h2,h3,h4,button,td,th,label,div"))
      .filter((el) => el.childNodes.length && Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim().length > 1));
    let lowContrast = 0, checked = 0, worst = 99, worstHard = 99;
    const examples = [];
    const seen = new Set();
    for (const el of texts) {
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none" || parseFloat(cs.opacity) < 0.4) continue;
      // B231: the gloss's moving copy of a text (Shimmer) is a highlight passing over the real text,
      // which is checked on its own; the copy is never read alone
      if (el.closest(".lc-shim-win")) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) continue;
      if (rect.bottom < 0 || rect.top > innerHeight * 3) continue;
      // B40: off the window sideways is never seen - the pane's hidden terminal (left -99999) drew
      // its white rows "on" the light page and read 1:1 once it held a full screen of text.
      if (rect.right < 0 || rect.left > innerWidth) continue;
      const fg = resolve(cs.color); if (!fg || fg.a < 0.4) continue;
      const bg = bgOf(el);
      const size = parseFloat(cs.fontSize); const bold = parseInt(cs.fontWeight) >= 700;
      const large = size >= 24 || (size >= 18.66 && bold);
      const ratio = contrast(fg, bg);
      // R50: one check per distinct TEXT in its colour - deduping per colour+size+tag let one clean
      // sample stand for every other element that shares its style.
      const key = `${cs.color}|${(el.textContent || "").trim().slice(0, 60)}`; if (seen.has(key)) continue; seen.add(key);
      checked++;
      const min = large ? 3 : 4.5;
      if (ratio < min) {
        lowContrast++; if (ratio < worst) worst = ratio;
        if (!large && ratio < worstHard) worstHard = ratio;
        if (examples.length < 12) examples.push(`${ratio.toFixed(2)}:1 "${(el.textContent || "").trim().slice(0, 26)}" @${Math.round(size)}px`);
      }
    }
    const hard = worstHard < 3.0 || lowContrast >= 8;
    return { checked, lowContrast, worst: worst === 99 ? null : Number(worst.toFixed(2)), hard, examples };
  });
}

/** A colour transition still pending is finished before a contrast scan: the scan judges the colours a
 *  screen rests in. B235: under parallel jobs a page can go without a frame for the whole settle, and a
 *  0.01 ms transition (Motion Off) then holds the old theme's colour ("Fable 5" read 1.23:1 on white).
 *  The state's own theme needs it too: a drive that ends on a click left "Cancel sign-in" on the white
 *  of the "Sign in" button it replaces, and a slow runner failed on it. */
const finishTransitions = (page) =>
  page.evaluate(() => {
    for (const a of document.getAnimations()) if (typeof CSSTransition !== "undefined" && a instanceof CSSTransition) a.finish();
  }).catch(() => {});

// B159: wait for the page to be idle instead of a fixed time.
//
// `settle(page, ms)` returns as soon as the page is idle, and never later than `ms`: the fixed wait
// it replaces is its upper bound, so a state is never slower than before. Idle = all of
//   - no `setTimeout` that is due within the window (`IDLE_PROBE` tracks them; one due after the
//     window would not have fired during the old fixed wait either, so it is ignored);
//   - no CSS animation or transition that ends within the window (infinite ones are ignored);
//   - fonts loaded (`document.fonts.status`);
//   - no DOM change for `QUIET_MS`, counted from the start of the wait, so a change that lands just
//     after the wait starts (a React commit after an emitted event) is waited for;
//   - no request in flight (a lazy chunk, an image).
// Intervals are not tracked (clocks and pollers never stop); a state that waits for an interval's
// tick keeps a fixed `page.waitForTimeout` with a one-line reason.

export const QUIET_MS = 60;

/** Injected before the app and the mock, in every frame; only the top frame is asked. */
export const IDLE_PROBE = `(() => {
  if (window.__gateIdle) return;
  const pending = new Map();
  const st = window.setTimeout.bind(window);
  const ct = window.clearTimeout.bind(window);
  window.setTimeout = function (fn, ms, ...args) {
    const due = performance.now() + (Number(ms) || 0);
    let id;
    const run = typeof fn === "function" ? (...a) => { pending.delete(id); return fn(...a); } : fn;
    id = st(run, ms, ...args);
    if (typeof fn === "function") pending.set(id, due);
    return id;
  };
  window.clearTimeout = function (id) { pending.delete(id); return ct(id); };
  let lastChange = performance.now();
  const watch = () => new MutationObserver(() => { lastChange = performance.now(); })
    .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  watch();
  window.__gateIdle = (start, deadline, quiet) => {
    const now = performance.now();
    for (const due of pending.values()) if (due <= deadline) return false;
    for (const a of document.getAnimations()) {
      if (a.playState !== "running") continue;
      const t = a.effect && a.effect.getComputedTiming();
      if (!t || !Number.isFinite(t.endTime)) continue;
      const left = (t.endTime - (t.localTime ?? 0)) / Math.abs(a.playbackRate || 1);
      if (now + left <= deadline) return false;
    }
    if (document.fonts && document.fonts.status !== "loaded") return false;
    return now - Math.max(lastChange, start) >= quiet;
  };
})();`;

/** Requests in flight per page, counted from `trackRequests`. */
const inflight = new WeakMap();
export function trackRequests(page) {
  inflight.set(page, 0);
  const dec = () => inflight.set(page, Math.max(0, (inflight.get(page) ?? 1) - 1));
  page.on("request", () => inflight.set(page, (inflight.get(page) ?? 0) + 1));
  page.on("requestfinished", dec);
  page.on("requestfailed", dec);
}

export async function settle(page, ms) {
  if (!(ms > 0)) return;
  const end = Date.now() + ms;
  let window_;
  try {
    window_ = await page.evaluate((m) => [performance.now(), performance.now() + m], ms);
  } catch {
    return settle(page, Math.max(0, end - Date.now()));
  }
  const [start, deadline] = window_;
  for (;;) {
    const left = end - Date.now();
    if (left <= 0) return;
    try {
      await page.waitForFunction(
        ([s, d, q]) => (window.__gateIdle ? window.__gateIdle(s, d, q) : false),
        [start, deadline, QUIET_MS],
        { timeout: left, polling: 16 },
      );
    } catch (e) {
      if (/Timeout/.test(String(e))) return;
      return settle(page, Math.max(0, end - Date.now()));
    }
    if ((inflight.get(page) ?? 0) === 0) return;
    await settle(page, Math.min(16, Math.max(0, end - Date.now())));
  }
}

/** s836 point 7 / F1: how long the CSS background/colour transitions need to finish after the
 *  theme class is switched. `--motion-fast` is 120 ms; 350 ms clears it with margin. */
const THEME_SETTLE_MS = 350;

/** B196: the platform the app sees is the state's, never the host's - the launcher ships for macOS
 *  and Windows (owner 2026-10-14), and the gate gives the same verdict on either machine. Every state
 *  is a Mac unless it says `platform: "win"`; a state's own `extraInit` may still redefine it
 *  (configurable, so the B155_WIN strings keep working). */
const PLATFORMS = {
  mac: ["MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"],
  win: ["Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"],
};
const pinPlatform = (platform) => {
  const [p, ua] = PLATFORMS[platform] ?? PLATFORMS.mac;
  return `Object.defineProperty(navigator, "platform", { get: () => ${JSON.stringify(p)}, configurable: true });
    Object.defineProperty(navigator, "userAgent", { get: () => ${JSON.stringify(ua)}, configurable: true });`;
};

/** B415 / B935: the app folds action groups, by default to one line even while a turn runs ("now"). The
 *  states written before check the rows inside those groups, so the gate seeds "Always open" unless a
 *  state asks for "done" (the B415 states) or for the app's default, "now". */
const actionGroupsInit = (mode) =>
  mode === "now" ? `window.localStorage.removeItem("claude-launcher:action-groups");` : `window.localStorage.setItem("claude-launcher:action-groups", "${mode}");`;

async function shot(name, { width = 1440, height = 900, theme = "dark", drive, extraInit = "", platform = "mac", actionGroups = "open" } = {}) {
  // `--dsf 2`: a look at Retina density (comparison pages shown 1:1 on a Mac); the gate itself runs at 1.
  // B493 review: a fixed locale, so dates and times in the shots (the day in front of an older
  // stamp) read the same on every machine - never the machine's own language.
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: Number(arg("dsf", "1")) || 1, colorScheme: theme === "dark" ? "dark" : "light", locale: "en-US" });
  await ctx.addInitScript(IDLE_PROBE);
  await ctx.addInitScript(MOCK);
  // B36: an init script runs in EVERY frame; the drawer's PDF frame has no localStorage, so the
  // seeding below is for the app's own (top) frame only.
  await ctx.addInitScript(`if (window.top === window) {
    window.localStorage.setItem("theme", ${JSON.stringify(theme)});
    // the projects stand open: most states start a session from their rows (a new window has them folded)
    window.localStorage.setItem("lc.projectsOpen", "true");
    ${actionGroupsInit(actionGroups)}
    ${pinPlatform(platform)}
    ${extraInit}
  }`);
  // B188: `--css <file>` lays a stylesheet over the app's own (a palette proposal's token set), so
  // the same states render under each proposal. Appended last in <head>: it wins at equal weight.
  if (OVERLAY_CSS) {
    await ctx.addInitScript(`if (window.top === window) document.addEventListener("DOMContentLoaded", () => {
      const s = document.createElement("style"); s.dataset.gateOverlay = "1"; s.textContent = ${JSON.stringify(OVERLAY_CSS)};
      document.head.appendChild(s);
    });`);
  }
  const page = await ctx.newPage();
  // B776 (2.12): on a Mac the app's shortcuts take Cmd alone (Control is the text field's own key
  // there), so a state's "Control+<key>" app shortcut is pressed as "Meta+<key>" when the page is
  // a Mac. Editing keys (select all, copy, paste, cut, Enter) keep Control: the host's browser,
  // not the app, handles those.
  if (platform === "mac") {
    const press = page.keyboard.press.bind(page.keyboard);
    page.keyboard.press = (key, opts) =>
      press(/^Control\+(?![aAcCvVxX]$|Enter$)/.test(key) ? key.replace(/^Control\+/, "Meta+") : key, opts);
  }
  // 2026-11-25 (the plan's definition of done, §4.2: a timing spec also under CPU load):
  // GATE_CPU_THROTTLE=4 slows the page's CPU four times (Chrome's DevTools throttling)
  if (Number(process.env.GATE_CPU_THROTTLE) > 1) {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.GATE_CPU_THROTTLE) });
  }
  trackRequests(page);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // B159: "load", then settle() waits for the app to go idle (requests, timers, DOM) - not networkidle's fixed 500 ms.
  await page.goto(URL_, { waitUntil: "load" });
  await settle(page, 800);
  // s822: the app re-adds .dark on boot regardless of the stored theme in this mock (the light shots
  // used to come out dark); force the class to match the requested theme before driving.
  await page.evaluate((t) => { if (t === "dark") document.documentElement.classList.add("dark"); else document.documentElement.classList.remove("dark"); }, theme);
  // s836 point 7 / F1 — SETTLE before photographing or measuring.
  //
  // The audited "empty-state cards are dark-on-dark, 1.30:1" (s835 F1) was an artefact of THIS
  // line: several surfaces animate their background (`.lc-empty-card` has
  // `transition: background var(--motion-fast)`), and the shot was taken in the same frame the
  // class was stripped. Measured with scripts/probe-empty-card.mjs on the same dist: at t+0 the
  // card computes `oklab(0.145 …)` - the DARK token, mid-transition - and at t+200ms it is
  // `rgb(255,255,255)` with near-black text (~16:1). An instrument that photographs during a
  // transition reports colours that were never a resting state.
  await settle(page, THEME_SETTLE_MS);
  if (drive) {
    try {
      await drive(page);
    } catch (e) {
      // A red state still leaves a picture of what WAS drawn, so the reader sees why it failed.
      await page.screenshot({ path: join(OUT, name + ".FAILED.png") }).catch(() => {});
      throw e;
    }
  }
  await page.screenshot({ path: join(OUT, name + ".png") });
  // B654: GATE_STYLE_DUMP=<dir> writes every element's computed style (and its ::before / ::after) as
  // one hash per element path, so a stylesheet reorganisation is proven to change no style: dump
  // before, dump after, compare (scripts/style-dump-diff.mjs). Animations are frozen first.
  if (process.env.GATE_STYLE_DUMP) await dumpStyles(page, join(process.env.GATE_STYLE_DUMP, name + ".json"));
  const unhandled = await page.evaluate(() => window.__mockUnhandled ?? []);
  // s603: an ErrorBoundary-caught crash renders `<h1>Render error</h1>` (main.tsx) WITHOUT firing a
  // pageerror, so `errors` alone misses it — it missed the Settings null-log crash. Detect the
  // fallback directly so a white-screened view is a real finding, not a silent ok:true.
  const crashed = await page
    .locator("h1", { hasText: "Render error" })
    .count()
    .then((n) => n > 0)
    .catch(() => false);
  // s605: WCAG contrast on the rendered pixels (only meaningful if the view didn't crash — a
  // white-screened ErrorBoundary would report bogus contrast). Tolerant: a scan failure → null.
  // Scan BOTH shipped themes per state (not just the state's configured theme): the app ships a
  // light/dark toggle, so a badge legible in one theme can be illegible in the other. Toggle the
  // .dark class in place — CSS vars re-resolve instantly, no re-navigation.
  if (!crashed) await finishTransitions(page);
  const contrast = crashed ? null : await scanContrast(page).catch(() => null);
  let contrastAlt = null;
  // B490 (owner 2026-11-08, pick 3): the quick suite (--dark-only) skips the light scan - a light
  // result only ever WARNS (below), so it never changed the quick verdict; the full gate keeps it.
  if (!crashed && !DARK_ONLY) {
    await page.evaluate((t) => {
      if (t === "dark") document.documentElement.classList.remove("dark");
      else document.documentElement.classList.add("dark");
    }, theme);
    await settle(page, THEME_SETTLE_MS);
    await finishTransitions(page);
    contrastAlt = await scanContrast(page).catch(() => null);
  }
  const altTheme = theme === "dark" ? "light" : "dark";
  await ctx.close();
  return { errors, unhandled, crashed, contrast, contrastAlt, theme, altTheme };
}

export const log = [];

// B159: `step()` only queues a state; `runQueued(jobs)` runs the queue, up to `jobs` states at a time
// in pages of the one browser, each in its own fresh context. A state's console lines are held and
// printed with its result, in the queue's order, so the output reads as a sequential run.
const queue = [];
const held = new AsyncLocalStorage();
const print = console.log.bind(console);
console.log = (...args) => {
  const lines = held.getStore();
  if (lines) lines.push(args);
  else print(...args);
};

export async function step(name, opts) {
  // B188: a comma-separated list picks several states (each part is a substring, as before)
  if (ONLY && !ONLY.split(",").some((part) => part.trim() && name.includes(part.trim()))) return;
  if (LIST) {
    console.log(name);
    return;
  }
  // the quick release suite: a light state on Windows is left out, one on the Mac (the default
  // platform) runs dark, so the Mac's window chrome stays covered
  if (DARK_ONLY && opts?.theme === "light") {
    if ((opts.platform ?? "mac") !== "mac") return;
    queue.push({ name: `${name}~dark`, opts: { ...opts, theme: "dark" }, twin: twinKey(name, opts) });
    return;
  }
  queue.push({ name, opts, twin: DARK_ONLY ? twinKey(name, opts) : null });
}


/** Runs every queued state, `jobs` at a time (1 = one after another). */
export async function runQueued(jobs = 1) {
  const { kept: items, skipped } = DARK_ONLY ? withoutTwins(queue.splice(0)) : { kept: queue.splice(0), skipped: [] };
  if (skipped.length) print(`render-audit: ${skipped.length} light state(s) run dark are twins of a dark state and are left out (B490): ${skipped.slice(0, 6).map((s) => s.name).join(", ")}${skipped.length > 6 ? ", ..." : ""}`);
  const done = new Array(items.length);
  let next = 0;
  let flushed = 0;
  const flush = () => {
    while (flushed < items.length && done[flushed]) {
      for (const args of done[flushed].lines) print(...args);
      log.push(...done[flushed].entries);
      flushed++;
    }
  };
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      const lines = [];
      const entries = [];
      await held.run(lines, () => runStep(items[i].name, items[i].opts, entries));
      done[i] = { lines, entries };
      flush();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, items.length)) }, worker));
}

async function runStep(name, opts, log) {
  // B221: each state's wall time, for the slowest-states table at the end of a run
  const t0 = Date.now();
  const ms = () => Date.now() - t0;
  try {
    const r = await shot(name, opts);
    const ok = r.errors.length === 0 && !r.crashed; // a pageerror OR an ErrorBoundary crash = broken
    // Illegible text in EITHER shipped theme = a real visual defect. Track which theme(s) failed.
    const badThemes = [];
    if (r.contrast && r.contrast.hard) badThemes.push({ theme: r.theme, ...r.contrast });
    if (r.contrastAlt && r.contrastAlt.hard) badThemes.push({ theme: r.altTheme, ...r.contrastAlt });
    const cHard = badThemes.length > 0;
    // Dark = the launcher's DEFAULT theme → dark hard-fails BLOCK. Light is opt-in → light hard-fails
    // WARN (visible, non-blocking) so the gate isn't perpetually red on opt-in-theme debt.
    const darkBad = badThemes.filter((b) => b.theme === "dark");
    const lightBad = badThemes.filter((b) => b.theme === "light");
    // R50: every sub-AA text in the light theme is reported (WARN), not only a "hard" failure.
    const lightScan = r.theme === "light" ? r.contrast : r.contrastAlt;
    const lightSoft = lightScan && lightScan.lowContrast > 0 && !lightBad.length ? [{ theme: "light", ...lightScan }] : [];
    log.push({ name, ms: ms(), ok, lightSoft, errors: r.errors, crashed: r.crashed, contrast: r.contrast, contrastAlt: r.contrastAlt, contrastHard: cHard, badThemes, darkBad, lightBad, unhandled: [...new Set(r.unhandled)] });
    const cflag = cHard ? "  ⚠ contrast " + badThemes.map((b) => `${b.theme} ${b.worst}:1 (${b.lowContrast}/${b.checked})`).join(" · ") : "";
    console.log(ok ? "✓" : "✗", name, r.crashed ? "ERRORBOUNDARY-CRASH" : "", r.errors.length ? "PAGEERRORS:" + r.errors.length : "", cflag, r.unhandled.length ? "unhandled:" + [...new Set(r.unhandled)].join(",") : "");
  } catch (e) {
    log.push({ name, ms: ms(), ok: false, fail: String(e).slice(0, 300) });
    console.log("✗", name, String(e).slice(0, 200));
  }
}

// R46 / B155 (A4) / B911: the left panel's foot keeps its controls in ONE row - the account, how many
// panes are on the screen (from two sessions on), mute, feedback, settings.
export const footerOneRow = async (p) => {
  const tops = await p.evaluate(() =>
    [...document.querySelectorAll(".lc-foot-row .ui-ib, .lc-foot-row .lc-avatar, .lc-foot-row .lc-count button")]
      .filter((b) => b.getClientRects().length > 0)
      .map((b) => ({ t: (b.getAttribute("aria-label") || b.textContent || "").trim(), top: Math.round(b.getBoundingClientRect().top), w: Math.round(b.getBoundingClientRect().width) })),
  );
  console.log(`    r46: ${JSON.stringify(tops)}`);
  for (const re of [/^V?ersion|, version|^Version/i, /sound|mute/i, /^Feedback$/, /^Settings$/]) if (!tops.some((b) => re.test(b.t))) throw new Error(`r46: the foot has no ${re}: ${JSON.stringify(tops)}`);
  if (Math.max(...tops.map((b) => b.top)) - Math.min(...tops.map((b) => b.top)) > 6) throw new Error(`r46: the footer wraps: ${JSON.stringify(tops)}`);
};

// B29: every empty composer in a grid row has the same height (bottoms aligning is B3; this is
// the box itself - an empty box measured its transparent placeholder, which wrapped in a narrow pane).
export const assertEqualComposers = async (p, tag) => {
  const boxes = await p.evaluate(() =>
    [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")].map((pane) => {
      const line = pane.querySelector(".lc-input-line");
      const ta = pane.querySelector(".lc-input-text");
      const r = line?.getBoundingClientRect();
      return {
        top: Math.round(pane.getBoundingClientRect().top),
        short: pane.hasAttribute("data-short"),
        h: r ? Math.round(r.height) : null,
        ta: ta ? { h: Math.round(ta.getBoundingClientRect().height), sh: ta.scrollHeight, inline: ta.style.height, w: Math.round(ta.clientWidth), empty: ta.value === "" } : null,
      };
    }),
  );
  console.log(`    ${tag}: ${JSON.stringify(boxes)}`);
  const rows = new Map();
  // A short pane draws a tighter composer on purpose (`.lc-pane[data-short]`), so compare like with like.
  for (const b of boxes) if (b.ta?.empty) { const k = `${b.top}${b.short ? " short" : ""}`; rows.set(k, [...(rows.get(k) ?? []), b.h]); }
  for (const [top, hs] of rows) {
    if (Math.max(...hs) - Math.min(...hs) > 1) throw new Error(`${tag}: composers in the row at y=${top} differ in height: ${hs.join("/")} px`);
  }
};

/** B155: the sidebar is hidden below 1200 px (or by Cmd+B) - pin it by hand. True if it was pinned here. */
export const ensureSidebar = async (page) => {
  if ((await page.locator("aside.lc-sidebar").count()) > 0) return false;
  const toggle = page.locator("[data-testid='hidden-sidebar-cluster'] [data-testid='sidebar-toggle']");
  if ((await toggle.count()) === 0) return false;
  await toggle.first().click();
  await settle(page, 300);
  return true;
};

export const spawnAgent = async (page, name) => {
  // B155: once a pane is open, the project row itself (the Open sessions rows above it name the
  // same project now, so "the second text match" is no longer the project row).
  if ((await page.locator(".lc-grid").count()) > 0) {
    // below 1200 px the sidebar unpins itself (B155): pin it for the click, then put it back
    const pinnedHere = await ensureSidebar(page);
    const row = page.locator(`[data-testid='project-row'][data-agent-id='${name}']`);
    if ((await row.count()) > 0) {
      await row.first().click({ force: true });
      await settle(page, 500);
      if (pinnedHere) await page.locator("[data-testid='sidebar-toggle']").first().click();
      return;
    }
  }
  // EmptyState quick-spawn card = occurrence nth(1) (sidebar row is nth(0));
  // after first spawn the EmptyState is gone → fall back to the sidebar "+" via dblclick on row.
  const occurrences = await page.getByText(name, { exact: true }).count();
  const target = occurrences > 1 ? page.getByText(name, { exact: true }).nth(1) : page.getByText(name, { exact: true }).first();
  await target.click({ force: true });
  await settle(page, 500);
};

// B155 (A4): the launch options live in the Projects "+" popover - open it first.
export const openLaunchOptions = async (p) => {
  if ((await p.locator("[data-testid='projects-add-popover']").count()) > 0) return;
  // below 1200 px the sidebar is unpinned (B155): pin it by hand, as he would, to reach "+"
  await ensureSidebar(p);
  await p.locator("[data-testid='projects-add']").first().click();
  await settle(p, 300);
};

export const spawnAndStream = (events, sessId) => async (page) => {
  await spawnAgent(page, "alpha");
  await settle(page, 300);
  // B221 (owner 2026-10-18: "can it be sped up?"): a long conversation goes in chunks of eight
  // records per round trip, with one settle per chunk - it was one round trip and one settle per
  // record, ~20 s of a 180-record state. A short one keeps its record-by-record pace.
  const chunk = events.length > 16 ? 8 : 1;
  for (let i = 0; i < events.length; i += chunk) {
    const lines = events.slice(i, i + chunk).map((ev) => JSON.stringify(ev));
    await page.evaluate(([sid2, ls]) => { for (const line of ls) window.__mockEmit("claude-stream:" + sid2, { type: "stdout", line }); }, [sessId, lines]);
    await settle(page, 120);
  }
  await settle(page, 800);
};
