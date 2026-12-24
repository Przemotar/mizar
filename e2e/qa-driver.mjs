// B303 - the driver behind `e2e/qa-run.mjs`, per platform.
//
// qa-run drives the audit instance's webview. On Windows that webview is WebView2, which speaks
// CDP, and qa-run uses Playwright's `page` / `locator` objects over `connectOverCDP` - unchanged.
// On macOS the webview is WKWebView: no CDP at all. The app has its own channel instead, the
// `/ui/*` verbs on the hook port (`e2e/ui-driver-client.mjs`, armed with LC_AUDIT_DRIVER=1), and
// this file puts the small slice of Playwright that qa-run uses on top of those verbs:
//
//   page.locator(css)  .first() .last() .locator(css) .getByText(re)
//   locator.click({timeout, position}) .fill(text) .innerText() .isVisible() .screenshot({path})
//   page.keyboard.press("Control+Shift+B")   page.screenshot({path})   page.setViewportSize()
//
// so the steps in qa-run read the same on both platforms. The pure parts (arguments, the key
// table, the driver choice, the twin's path and launch, selector translation, crop geometry) are
// exported for `e2e/qa-driver.test.mjs`.
//
// What the UI channel cannot do the way CDP does, composed from the verbs that exist:
//   - `query` answers the FIRST match and caps `text` at 400 characters (src/lib/ui-driver.ts).
//     A longer text is read by walking `<sel> > :nth-child(k)` and joining the visible children;
//     text nodes loose beside element children of a big container are lost on that walk, and a
//     walk that hits its budget ends in TRUNCATED_MARK, never silently.
//   - `.last()` of `A > B` becomes `A > :nth-last-child(1 of B)` (WebKit has had `of S` since
//     Safari 9); any other `.last()` asks `query` for its last match (`nth: -1`) and goes on with the
//     path it answers. A `:text("...")` is looked for in every match of its selector.
//   - `:text("...")` and `getByText(re)` are searched by the same walk: the deepest visible
//     element whose text matches, addressed by its structural path.
//   - an element shot is the window shot (`/ui/screenshot` by CGWindowID) cropped with `sips`.
//   - keys are synthetic DOM events: they reach the app's handlers but do no native editing.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, posix, win32 } from "node:path";
import { UiDriver } from "./ui-driver-client.mjs";
import { AUDIT_IDENTIFIER, AUDIT_PRODUCT } from "./audit-instance.mjs";

// ---------------------------------------------------------------- arguments and choices (pure)

/** Every flag qa-run reads (`--count-sends` and `--real-settings` in qa-run.mjs itself). */
const QA_FLAGS = ["port", "cdp", "out", "catalog", "only", "budget-usd", "keep", "dry", "show", "app", "fresh-root", "driver", "count-sends", "real-settings"];

/** qa-run's command line. An unknown flag is refused: `--help` once ran the whole catalogue on real
 *  sessions. `env.TEMP` first keeps the Windows default exactly as it was. */
export function parseQaArgs(argv, { env = process.env, platform = process.platform, now = Date.now() } = {}) {
  const unknown = argv.find((a) => a.startsWith("--") && !QA_FLAGS.includes(a.slice(2)));
  if (unknown) throw new Error(`no flag ${unknown}; it reads ${QA_FLAGS.map((f) => `--${f}`).join(" ")}`);
  const value = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  const flag = (name) => argv.includes(`--${name}`);
  return {
    port: Number(value("port", "1446")),
    cdp: Number(value("cdp", "9333")),
    out: value("out", (platform === "win32" ? win32 : posix).join(env.TEMP ?? env.TMPDIR ?? ".", `qa-run-${now}`)),
    catalog: value("catalog", "docs/qa/b250/CATALOG.json"),
    only: value("only", null)?.split(",").map((s) => s.trim()) ?? null,
    budgetUsd: Number(value("budget-usd", "5")),
    keep: flag("keep"),
    dry: flag("dry"),
    show: flag("show"),
    app: value("app", null),
    // B855: where a `fresh_folder` case makes its folder (outside any tree Claude Code trusts)
    freshRoot: value("fresh-root", null),
    driver: chooseDriver(platform, value("driver", null)),
  };
}

/**
 * CDP where the webview speaks it (WebView2); the app's own UI channel on macOS. `--driver` may
 * only name the platform's own (CDP never answers from WKWebView, and the UI path launches a
 * macOS bundle), so anything else is refused rather than half-run.
 */
export function chooseDriver(platform, override = null) {
  const own = platform === "darwin" ? "ui" : "cdp";
  if (override !== null && override !== own) {
    throw new Error(`--driver ${override} does not run on ${platform} (its driver is ${own})`);
  }
  return own;
}

/** The owner's own launcher serves this port; a QA run never binds or drives it. */
export const OWNER_PORT = 1436;

/**
 * A catalogue step's `key` as a Playwright key string, per platform.
 *
 * `ctrl-u` stays Control on macOS too: it is Claude Code's own line clear (a terminal control
 * character, Ctrl on every platform), not an app shortcut. `mod-<k>` is the platform's primary
 * modifier for an app shortcut (Cmd on macOS, Ctrl elsewhere) - no case uses one yet.
 */
export function qaKey(name, platform = process.platform) {
  const fixed = { esc: "Escape", enter: "Enter", up: "ArrowUp", down: "ArrowDown", tab: "Tab", "ctrl-u": "Control+U", left: "ArrowLeft", right: "ArrowRight" };
  if (fixed[name]) return fixed[name];
  const mod = /^mod-(.+)$/.exec(String(name));
  if (mod) return `${platform === "darwin" ? "Meta" : "Control"}+${mod[1].length === 1 ? mod[1].toUpperCase() : mod[1]}`;
  return name;
}

/** The app's buffer capture. Its handler checks `ctrlKey` on every platform (use-pane-diagnostics.ts). */
export const CAPTURE_KEY = "Control+Shift+B";

/** A Playwright key string ("Control+Shift+B") as the `/ui/key` verb's key and modifiers. */
export function parsePwKey(combo) {
  const parts = String(combo).split("+");
  // "Control++" names the plus key itself
  const key = combo.endsWith("++") ? "+" : parts.pop();
  const names = { control: "ctrl", ctrl: "ctrl", shift: "shift", alt: "alt", meta: "meta", command: "meta", cmd: "meta" };
  const modifiers = parts.filter(Boolean).map((m) => names[m.toLowerCase()] ?? m.toLowerCase());
  return { key, modifiers };
}

// ---------------------------------------------------------------- the macOS twin (pure parts)

/**
 * Where the audit twin's `.app` may be, in order: this checkout's audit target dir (what
 * `auditBuildCommand` produces), this checkout's release bundle dir, then the same two in the
 * main checkout (a worktree has no `target/` of its own).
 */
// The macOS twin's paths are POSIX on every host, so its tests pass on Windows too.
export function macAuditAppCandidates(launcherDir, mainDir = null) {
  const app = `${AUDIT_PRODUCT}.app`;
  const roots = [launcherDir, ...(mainDir && mainDir !== launcherDir ? [mainDir] : [])];
  return roots.flatMap((r) => [
    posix.join(r, "src-tauri", "target", "audit", "release", "bundle", "macos", app),
    posix.join(r, "src-tauri", "target", "release", "bundle", "macos", app),
  ]);
}

/**
 * The twin's bundle as a REAL absolute path: a relative or symlinked `--app` otherwise differs
 * from the executable path `ps` reports, and `macStopTwin` then refuses to stop the twin it started.
 */
export function resolveMacAuditApp({ flag = null, launcherDir, mainDir = null, exists = existsSync, real = realpathSync, cwd = process.cwd() }) {
  if (flag) {
    const abs = posix.join(flag.startsWith("/") ? "" : cwd, flag);
    return exists(abs) ? real(abs) : null;
  }
  const found = macAuditAppCandidates(launcherDir, mainDir).find((p) => exists(p));
  return found ? real(found) : null;
}

/** The bundle's CFBundleIdentifier (`plutil`), or null when it cannot be read. */
export function bundleIdentifier(app, runner = spawnSync) {
  const r = runner("plutil", ["-extract", "CFBundleIdentifier", "raw", posix.join(app, "Contents", "Info.plist")], { encoding: "utf8" });
  return r?.status === 0 ? (r.stdout ?? "").trim() || null : null;
}

/**
 * Why `app` must not be started as the audit twin, or null when it may. Only the audit identity
 * passes: started with an armed driver, the owner's own bundle would run against HIS config dir.
 */
export function auditBundleRefusal(app, identifier) {
  if (identifier === AUDIT_IDENTIFIER) return null;
  return `refused: ${app} is ${identifier ?? "a bundle without a readable identifier"}, not the audit twin (${AUDIT_IDENTIFIER})`;
}

/** The main checkout of a worktree (git's common dir is `<main>/.git`); null without git. */
export function mainCheckoutDir(launcherDir, runner = spawnSync) {
  const r = runner("git", ["-C", launcherDir, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" });
  const common = r?.status === 0 ? (r.stdout ?? "").trim() : "";
  return common ? dirname(common) : null;
}

/** `open` arguments for the twin: a new instance, in the background unless `show`, driver armed. */
/** B789: what an isolated run's sessions read - no user settings (the owner's hooks, his statusLine). */
export const QA_SETTING_SOURCES = "project,local";

export function macOpenArgs(app, port, { show = false, isolate = false } = {}) {
  return [
    ...(show ? [] : ["-g"]),
    "-n",
    app,
    "--env",
    "LC_AUDIT_DRIVER=1",
    "--env",
    `LC_HOOK_PORT=${port}`,
    ...(show ? [] : ["--env", "CLAUDE_LAUNCHER_BACKGROUND_WINDOW=1"]),
    // B789: the twin passes it to its sessions as --setting-sources (never the shipped Mizar)
    ...(isolate ? ["--env", `LC_QA_SETTING_SOURCES=${QA_SETTING_SOURCES}`] : []),
  ];
}

/** The binary inside the bundle; a process we may stop must be running exactly this. */
/** The bundle's executable name from its Info.plist (the audit build names it claude-launcher-audit). */
export function bundleExecutable(plistText) {
  const m = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(String(plistText ?? ""));
  return m ? m[1].trim() : "claude-launcher";
}
const plistOf = (app) => {
  try {
    return readFileSync(posix.join(app, "Contents", "Info.plist"), "utf8");
  } catch {
    return "";
  }
};
/** The twin's binary: the bundle's own executable (B765: a stop compared the wrong name and refused). */
export const macAppBinary = (app, readPlist = plistOf) => posix.join(app, "Contents", "MacOS", bundleExecutable(readPlist(app)));

/** The pid listening on `port`, from `lsof -t` output; null when none or ambiguous. */
export function parseLsofPid(stdout) {
  const pids = [...new Set(String(stdout).split(/\s+/).filter((s) => /^\d+$/.test(s)))];
  return pids.length === 1 ? Number(pids[0]) : null;
}

/**
 * Stop only a pid whose executable is the twin's binary. Never the owner's copy. Synchronous, so
 * it also runs from an `exit` handler; it waits up to `waitMs` for the pid to go, because the
 * registry is written back after it and a twin still shutting down may write it again.
 */
export function macStopTwin(pid, app, { psCommand = psComm, kill = (p, s) => process.kill(p, s), alive = pidAlive, pause = pauseSync, waitMs = 3000 } = {}) {
  if (!pid) return { stopped: false, reason: "no pid - nothing was started" };
  const comm = psCommand(pid);
  if (comm !== macAppBinary(app)) {
    return { stopped: false, reason: `refused: pid ${pid} runs ${comm ?? "(unknown)"}, not the twin` };
  }
  try {
    kill(pid, "SIGTERM");
  } catch (e) {
    return { stopped: false, reason: `SIGTERM ${pid} failed: ${e}` };
  }
  for (let waited = 0; waited < waitMs && alive(pid); waited += 100) pause(100);
  return alive(pid) ? { stopped: false, reason: `SIGTERM ${pid}: still running after ${waitMs} ms` } : { stopped: true, reason: `SIGTERM ${pid}` };
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function pauseSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function psComm(pid) {
  try {
    return execFileSync("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

/** Pids running the twin's binary right now (a second twin would hand its launch to the first). */
export function twinPids(app) {
  try {
    return execFileSync("pgrep", ["-f", `^${macAppBinary(app).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`], { encoding: "utf8" }).split(/\s+/).filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

export function pidOnPort(port) {
  try {
    return parseLsofPid(execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }));
  } catch {
    return null;
  }
}

/**
 * The CGWindowID of `pid`'s main window, through JXA (no pyobjc needed, no Apple events, no
 * permission prompt). The largest normal-layer window wins; null when none.
 */
export function windowIdForPid(pid) {
  const js = [
    "ObjC.import('CoreGraphics');",
    "function run(argv){const pid=Number(argv[0]);",
    "const l=ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll,0)));",
    "const c=l.filter(w=>w.kCGWindowOwnerPID===pid&&w.kCGWindowLayer===0&&w.kCGWindowIsOnscreen).map(w=>({id:w.kCGWindowNumber,a:(w.kCGWindowBounds.Width||0)*(w.kCGWindowBounds.Height||0)}));",
    "c.sort((a,b)=>b.a-a.a);return c.length?String(c[0].id):''}",
  ].join("");
  try {
    const out = execFileSync("osascript", ["-l", "JavaScript", "-e", js, String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out ? Number(out) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- selectors (pure)

/** Split a selector list at its top-level commas (not inside quotes, brackets or parentheses). */
export function splitSelectorList(sel) {
  const out = [];
  let depth = 0;
  let quote = null;
  let cur = "";
  for (const ch of String(sel)) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** `scope :text("Yes")` -> {css: "scope", text: "Yes"}; a plain selector has `text: null`. */
export function parseTextPseudo(part) {
  // B769 (the Mac QA run 2.12): qa-run's answer step uses Playwright's `:text-is("...")` (the whole
  // text, exactly); it reached the driver as CSS and matched nothing.
  const exact = /^(.*?)\s*:text-is\((["'])(.*)\2\)\s*$/s.exec(part);
  if (exact) {
    const esc = exact[3].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return { css: exact[1].trim() || "html", text: new RegExp(`^\\s*${esc}\\s*$`) };
  }
  const m = /^(.*?)\s*:text\((["'])(.*)\2\)\s*$/s.exec(part);
  if (!m) return { css: part, text: null };
  return { css: m[1].trim() || "html", text: m[3] };
}

/**
 * `.last()` in CSS: `A > B` becomes `A > :nth-last-child(1 of B)`, which is exact. Anything else
 * has no CSS for "the last match in the document": null, and the caller falls back to the first.
 */
export function lastOfSelector(css) {
  // a quoted value may hold a ">" or a space the pattern below would split on
  if (/['"]/.test(String(css))) return null;
  const m = /^(.*\S)\s*>\s*([^\s>+~,]+)$/.exec(String(css).trim());
  return m ? `${m[1]} > :nth-last-child(1 of ${m[2]})` : null;
}

/** `A:has-text("x") B`: the A that holds the text, and what is looked for in it. Null without one. Pure. */
export function splitHasText(css) {
  const m = /^(.*?):has-text\((["'])(.*?)\2\)(.*)$/s.exec(css);
  return m ? { css: m[1].trim() || "*", text: m[3], rest: m[4] } : null;
}

/** Playwright's `:text("x")`: case-insensitive substring, whitespace collapsed. A RegExp tests as is. */
export function textMatches(matcher, text) {
  const t = String(text ?? "");
  if (matcher instanceof RegExp) return matcher.test(t);
  const norm = (s) => s.replace(/\s+/g, " ").trim().toLowerCase();
  return norm(t).includes(norm(String(matcher)));
}

/** How many matches of one selector a text is looked for in. */
const MATCHES_MAX = 40;

/** Tags innerText puts on their own line (its CSS defaults; a styled span cannot be told apart). */
const BLOCK_TAGS = new Set("address article aside blockquote br dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table tbody thead tfoot tr ul".split(" "));
export const isBlockTag = (tag) => BLOCK_TAGS.has(String(tag ?? "").toLowerCase());

/**
 * What goes between two sibling texts: a newline next to a block, or when the second starts below
 * the first (a flex column of spans); a space when it sits to the right with a gap (separate words);
 * nothing when the two touch (one word split across spans) or no geometry is known.
 */
export function separatorBetween(a, b) {
  if (isBlockTag(a?.tag) || isBlockTag(b?.tag)) return "\n";
  const ra = a?.rect;
  const rb = b?.rect;
  if (!ra || !rb || !(ra.w || ra.h) || !(rb.w || rb.h)) return "";
  if (rb.y >= ra.y + ra.h - 1) return "\n";
  if (rb.x > ra.x + ra.w + 0.5) return " ";
  return "";
}

/**
 * The crop rectangle (image pixels) of an element in a window shot. The webview fills the window
 * below its title bar, so `scale = image width / viewport width` and the title bar is what is left
 * over above the viewport. Clamped to the image; null when nothing would remain.
 */
export function cropRect({ imgW, imgH, viewW, viewH, rect }) {
  if (!imgW || !imgH || !viewW || !viewH || !rect) return null;
  const scale = imgW / viewW;
  const top = Math.max(0, Math.round(imgH - viewH * scale));
  const x = Math.max(0, Math.round(rect.x * scale));
  const y = Math.max(0, Math.round(top + rect.y * scale));
  const w = Math.min(imgW - x, Math.round(rect.w * scale));
  const h = Math.min(imgH - y, Math.round(rect.h * scale));
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

// ---------------------------------------------------------------- the UI-channel page

const TEXT_CAP = 400; // src/lib/ui-driver.ts TEXT_CAP
const DEFAULT_TIMEOUT = 30_000; // Playwright's own default for click / fill
const TEXT_WALK_SOFT = 800; // queries spent on line breaks (~1.2 s)
const TEXT_WALK_HARD = 4000; // queries spent reading past the cap (~6 s)
const CHILD_CAP = 2000; // children read per element
/** Appended to a text the walk could not read to its end: never a silent partial answer. */
export const TRUNCATED_MARK = "[…truncated by ui-driver]";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class UiLocator {
  constructor(page, chain) {
    this.page = page;
    this.chain = chain; // [{css, pick: "first"|"last"}, ...] or {text: string|RegExp}
  }
  locator(css) {
    return new UiLocator(this.page, [...this.chain, { css, pick: "first" }]);
  }
  getByText(matcher) {
    return new UiLocator(this.page, [...this.chain, { text: matcher, pick: "first" }]);
  }
  first() {
    return this.#pick("first");
  }
  last() {
    return this.#pick("last");
  }
  #pick(pick) {
    const chain = this.chain.slice();
    chain[chain.length - 1] = { ...chain[chain.length - 1], pick };
    return new UiLocator(this.page, chain);
  }

  /** The concrete CSS of the element this locator names now, or null. */
  async resolve() {
    let scope = null; // a single concrete selector
    for (const step of this.chain) {
      if (step.text !== undefined) {
        scope = await this.page.findByText(scope ?? "body", step.text);
        if (!scope) return null;
        continue;
      }
      let hit = null;
      for (const alt of splitSelectorList(step.css)) {
        const { css, text } = parseTextPseudo(alt);
        let sel = scope ? `${scope} ${css}` : css;
        const has = splitHasText(sel);
        if (has) {
          const own = await this.page.matchWithText(has.css, has.text, step.pick === "last");
          if (!own) continue;
          sel = own + has.rest;
        }
        const exact = step.pick === "last" ? lastOfSelector(sel) : null;
        if (exact) sel = exact;
        const q = await this.page.drv.query(sel);
        if (!q.ok) continue;
        const n = exact ? 1 : (q.matches ?? 1);
        if (text !== null && n > 1) {
          // the text may stand in any of the matches: they are searched in order, for a last() from the end
          for (let k = 0; k < Math.min(n, MATCHES_MAX) && !hit; k++) {
            const one = await this.page.drv.query(sel, { nth: step.pick === "last" ? -1 - k : k });
            if (one.ok && one.path) hit = await this.page.findByText(one.path, text);
          }
        } else if (text !== null) {
          hit = await this.page.findByText(sel, text);
        } else if (step.pick === "last" && n > 1) {
          const one = await this.page.drv.query(sel, { nth: -1 });
          if (one.ok && one.path) hit = one.path;
          else {
            // an app built before `nth`: say so where the case's reader sees it
            this.page.noteOnce(`last() of "${sel}": ${n} matches, the FIRST was used (it may be an older one)`);
            hit = sel;
          }
        } else {
          hit = sel;
        }
        if (hit) break;
      }
      if (!hit) return null;
      scope = hit;
    }
    return scope;
  }

  async #until(timeout, fn) {
    const end = Date.now() + (timeout ?? DEFAULT_TIMEOUT);
    let last = "not found";
    for (;;) {
      const sel = await this.resolve();
      if (sel) {
        const r = await fn(sel);
        if (r.ok) return r;
        last = r.error ?? "refused";
      }
      if (Date.now() >= end) throw new Error(`ui-driver: ${this.describe()}: ${last}`);
      await sleep(250);
    }
  }

  describe() {
    return this.chain.map((s) => (s.text !== undefined ? `text(${s.text})` : `${s.css}${s.pick === "last" ? ".last" : ""}`)).join(" >> ");
  }

  async click(opts = {}) {
    // `position` has no meaning for a DOM click; the element itself is clicked, at its centre.
    // NOT_VISIBLE / OCCLUDED are retried until the timeout, like Playwright's actionability wait.
    // A control that takes the pointer only while its row is hovered: no pointer stands here to hover, so it
    // is clicked by request, and the case's results say so.
    await this.#until(opts.timeout, async (sel) => {
      const r = await this.page.drv.click(sel, { force: opts.force === true });
      if (r.ok || !/^OCCLUDED/.test(String(r.error)) || !this.page.drv.evaluate) return r;
      const css = JSON.stringify(sel);
      const waits = await this.page.drv.evaluate(`getComputedStyle(document.querySelector(${css})).pointerEvents === "none"`);
      if (!waits.ok || waits.value !== true) return r;
      this.page.noteOnce(`${this.describe()}: shown on hover only, clicked without one`);
      return this.page.drv.click(sel, { force: true });
    });
  }
  async fill(text, opts = {}) {
    await this.#until(opts.timeout, (sel) => this.page.drv.type(sel, text));
  }
  /** Playwright's locator.press: the key is aimed at this element (B341: a pane-scoped key such as
   *  the capture key reaches the pane it names, not whatever holds focus). */
  async press(combo, opts = {}) {
    const { key, modifiers } = parsePwKey(combo);
    await this.#until(opts.timeout, (sel) => this.page.drv.key(key, modifiers, sel));
  }
  /** Playwright's locator.count, as far as the verbs tell: 0 when nothing resolves, else the
   *  matches of the resolved selector (B769: qa-run's answer step called it; the Mac run died on it). */
  async count() {
    const sel = await this.resolve();
    if (!sel) return 0;
    const q = await this.page.drv.query(sel);
    return q.ok ? (q.matches ?? 1) : 0;
  }
  async isVisible() {
    const sel = await this.resolve();
    if (!sel) return false;
    const q = await this.page.drv.query(sel);
    return q.ok && q.visible === true;
  }
  /** A picture on the clipboard, pasted into this element. */
  async pastePicture(imageBase64) {
    const sel = await this.resolve();
    const r = sel ? await this.page.drv.call("paste", { selector: sel, imageBase64 }) : { ok: false, error: "not found" };
    if (!r.ok) throw new Error(`ui-driver: ${this.describe()}: ${r.error}`);
  }
  async inputValue() {
    const sel = await this.resolve();
    const q = sel ? await this.page.drv.query(sel) : { ok: false, error: "not found" };
    if (!q.ok) throw new Error(`ui-driver: ${this.describe()}: ${q.error}`);
    return q.value ?? "";
  }
  async innerText() {
    const sel = await this.resolve();
    if (!sel) throw new Error(`ui-driver: ${this.describe()}: not found`);
    const text = await this.page.readText(sel);
    // Playwright's innerText holds no box's words; here a message back in the box read as its bubble
    const box = await this.page.drv.query(`${sel} textarea`);
    const at = box.ok && box.text ? text.lastIndexOf(box.text) : -1;
    return at < 0 ? text : text.slice(0, at) + text.slice(at + box.text.length);
  }
  async screenshot({ path }) {
    const sel = await this.resolve();
    if (!sel) throw new Error(`ui-driver: ${this.describe()}: not found`);
    const q = await this.page.drv.query(sel);
    return this.page.shot(path, q.ok ? q.rect : null);
  }
}

/** The slice of Playwright's `Page` qa-run uses, over the app's `/ui/*` verbs. */
export class UiPage {
  constructor({ port, pid = null, log = () => {} }) {
    this.drv = new UiDriver(port);
    this.pid = pid;
    this.log = log;
    this.warned = new Set();
    this.noted = new Set();
    this.notes = [];
    this.shotsRefused = null;
    this.keyboard = { press: (combo) => this.press(combo) };
    this.windowId = windowIdForPid;
  }
  warnOnce(msg) {
    if (this.warned.has(msg)) return;
    this.warned.add(msg);
    this.log(`  ui-driver: ${msg}`);
  }
  /** A fact the case's results must carry (qa-run moves `takeNotes()` into `res.steps`). */
  noteOnce(msg) {
    if (this.noted.has(msg)) return;
    this.noted.add(msg);
    this.notes.push(msg);
    this.log(`  ui-driver: ${msg}`);
  }
  takeNotes() {
    return this.notes.splice(0);
  }
  /** A new case: the same fact is worth noting again. */
  resetNotes() {
    this.noted.clear();
    this.notes = [];
  }
  locator(css) {
    return new UiLocator(this, [{ css, pick: "first" }]);
  }
  async press(combo) {
    const { key, modifiers } = parsePwKey(combo);
    const r = await this.drv.key(key, modifiers);
    if (!r.ok) throw new Error(`ui-driver: key ${combo}: ${r.error}`);
  }
  async setViewportSize({ width, height }) {
    const r = await this.drv.resize(width, height);
    if (!r.ok) throw new Error(`ui-driver: resize: ${r.error}`);
  }
  /** `titleBar: true` = the case judges the title bar / traffic lights: a page-only shot is refused. */
  async screenshot({ path, titleBar = false }) {
    return this.shot(path, null, { titleBar });
  }

  /**
   * The children of `sel`, in order, with their query answers. Only `NOT_FOUND` ends the list; any
   * other refusal (a timeout, a transport error) throws, because a list cut short there reads as
   * a pane without its newest bubble.
   */
  async children(sel, budget = { n: 0, truncated: false }) {
    const out = [];
    for (let k = 1; ; k++) {
      if (k > CHILD_CAP) {
        budget.truncated = true;
        break;
      }
      const csel = `${sel} > :nth-child(${k})`;
      const q = await this.#counted(budget, csel);
      if (!q.ok) {
        if (String(q.error ?? "").startsWith("NOT_FOUND:")) break;
        throw new Error(`ui-driver: reading the children of ${sel}: ${q.error ?? "refused"}`);
      }
      out.push({ sel: csel, q });
    }
    return out;
  }

  /** innerText of `sel`, composed (`fullText`), marked when the walk could not reach its end. */
  async readText(sel) {
    const budget = { n: 0, truncated: false };
    const t = await this.fullText(sel, null, 0, budget);
    if (!budget.truncated) return t;
    this.warnOnce(`the text of ${sel} was cut short (${budget.n} queries); its end may be missing`);
    this.noteOnce(`text of "${sel}" truncated by the ui-driver walk - a NOT SEEN there is not evidence`);
    return `${t}\n${TRUNCATED_MARK}`;
  }

  /**
   * innerText, composed. A leaf answers its own `text` (textContent, capped at 400). An element
   * with element children answers them joined the way innerText reads (`separatorBetween`: a
   * newline next to a block or below, a space across a gap, nothing between touching spans),
   * except where its own text is the better answer: children all inline on one line (the spaces
   * between `<span>working</span> <span>3s</span>` are text nodes the walk cannot see), or loose
   * text the walk would lose. An invisible node is looked into one level (a `display: contents`
   * wrapper reports 0x0 while its children show); a hidden subtree is not walked.
   *
   * Cost: ~1.5 ms a query (measured on the twin, B303 dry run). The walk for line breaks stops after
   * `TEXT_WALK_SOFT` queries (an uncapped node then answers its own, complete, text); a node over
   * the cap is walked until `TEXT_WALK_HARD`, and past that the answer is marked truncated.
   */
  async fullText(sel, q = null, depth = 0, budget = { n: 0, truncated: false }) {
    q = q ?? (await this.#counted(budget, sel));
    if (!q.ok) {
      if (depth === 0) throw new Error(`ui-driver: reading ${sel}: ${q.error ?? "refused"}`);
      return "";
    }
    if (depth === 0 && (q.matches ?? 1) > 1) {
      this.noteOnce(`text of "${sel}" read from the first of ${q.matches} matches`);
    }
    const text = q.text ?? "";
    if (!text) return "";
    const capped = text.length >= TEXT_CAP;
    const hidden = q.visible === false && depth > 0;
    if (!hidden && !capped && budget.n >= TEXT_WALK_SOFT) return text;
    if (budget.n >= TEXT_WALK_HARD) {
      budget.truncated = true;
      return hidden ? "" : text;
    }
    const kids = await this.children(sel, budget);
    if (hidden) {
      const shown = kids.filter((c) => c.q.visible);
      return shown.length ? this.#joinKids(shown, depth, budget) : "";
    }
    if (!kids.length) return text;
    const oneLine = kids.every((c, i) => !isBlockTag(c.q.tag) && (i === 0 || separatorBetween(kids[i - 1].q, c.q) !== "\n"));
    const hiddenText = kids.some((c) => c.q.visible === false && c.q.text);
    if (!capped && oneLine && !hiddenText) return text;
    const joined = await this.#joinKids(kids, depth, budget);
    // loose text nodes beside the element children: the element's own text is the better answer,
    // unless it was capped and the walk read further
    const bare = (t) => t.replace(/\s/g, "").length;
    return bare(joined) >= bare(text) ? joined : text;
  }
  async #joinKids(kids, depth, budget) {
    let out = "";
    let prev = null;
    for (const c of kids) {
      const t = await this.fullText(c.sel, c.q, depth + 1, budget);
      if (!t) continue;
      out += prev ? separatorBetween(prev.q, c.q) + t : t;
      prev = c;
    }
    return out;
  }
  #counted(budget, sel) {
    budget.n++;
    return this.drv.query(sel);
  }

  /** The first (or last) match of `css` whose text holds `text`, as a path of its own; null for none. */
  async matchWithText(css, text, fromEnd) {
    const n = Math.min((await this.drv.query(css)).matches ?? 0, MATCHES_MAX);
    for (let k = 0; k < n; k++) {
      const one = await this.drv.query(css, { nth: fromEnd ? -1 - k : k });
      if (one.ok && one.path && textMatches(text, one.text)) return one.path;
    }
    return null;
  }

  /** A catalogue script (`eval` / `expect_eval`): one expression, its value back. */
  async runScript(src) {
    const r = await this.drv.evaluate(src);
    if (!r.ok) throw new Error(`ui-driver: eval: ${r.error}`);
    return r.value;
  }

  /** The deepest visible element under `sel` whose text matches; its structural selector or null. */
  async findByText(sel, matcher, q = null, depth = 0) {
    q = q ?? (await this.drv.query(sel));
    if (!q.ok) return null;
    if (depth === 0 && (q.matches ?? 1) > 1) {
      this.noteOnce(`text search under "${sel}" ran in the first of ${q.matches} matches`);
    }
    const text = q.text ?? "";
    if (q.visible === false && depth > 0) {
      // the same one-level look into a 0x0 wrapper as fullText; the wrapper itself is never the hit
      if (!text || !(text.length >= TEXT_CAP || textMatches(matcher, text))) return null;
      for (const c of await this.children(sel)) {
        if (!c.q.visible) continue;
        const hit = await this.findByText(c.sel, matcher, c.q, depth + 1);
        if (hit) return hit;
      }
      return null;
    }
    const capped = text.length >= TEXT_CAP;
    if (!capped && !textMatches(matcher, text)) return null;
    for (const c of await this.children(sel)) {
      const hit = await this.findByText(c.sel, matcher, c.q, depth + 1);
      if (hit) return hit;
    }
    return textMatches(matcher, text) ? sel : null;
  }

  /** A window shot by CGWindowID, cropped to `rect` (viewport CSS px) when one is given. */
  async shot(path, rect, { titleBar = false } = {}) {
    if (this.shotsRefused && titleBar) throw new Error(this.shotsRefused);
    // never the rect fallback: by region, screencapture photographs whatever is on top there -
    // the owner's own windows, with the twin behind them
    // no Screen Recording: the page itself is still drawn by the web view's own snapshot
    const winId = this.pid && !this.shotsRefused ? this.windowId(this.pid) : null;
    // B329: no on-screen window (the twin sits on another Space, behind the owner's full-screen
    // window) -> the web view's own snapshot, never the region fallback. Page only, no title bar;
    // cropRect below handles both (the title bar is what is left above the viewport).
    if (!winId && titleBar) throw new Error(`ui-driver: no on-screen window for pid ${this.pid} - this shot needs the title bar, and the web view snapshot has none`);
    if (!winId && !this.shotsRefused) this.noteOnce(`no on-screen window for pid ${this.pid}: shots are the web view's own snapshot (no title bar)`);
    const r = winId ? await this.drv.screenshot(path, winId) : await this.drv.snapshot(path);
    if (!r.ok) {
      if (/SCREEN_RECORDING/.test(String(r.error))) {
        this.shotsRefused = `ui-driver: screenshots refused (${r.error}) - grant Screen Recording to the audit app (CONTRIBUTING § Screen Recording consent)`;
        this.log(`  ${this.shotsRefused}`);
        if (!titleBar) return this.shot(path, rect);
      }
      throw new Error(`ui-driver: screenshot: ${r.error}`);
    }
    if (!rect) return;
    const view = await this.drv.query("html");
    const dims = sipsSize(path);
    const crop = cropRect({ imgW: dims?.w, imgH: dims?.h, viewW: view.clientWidth, viewH: view.clientHeight, rect });
    if (!crop) throw new Error(`ui-driver: nothing to crop for ${path}`);
    execFileSync("sips", ["-c", String(crop.h), String(crop.w), "--cropOffset", String(crop.y), String(crop.x), path, "--out", path], { stdio: "ignore" });
  }
}

function sipsSize(path) {
  try {
    const out = execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", path], { encoding: "utf8" });
    const w = Number(/pixelWidth:\s*(\d+)/.exec(out)?.[1]);
    const h = Number(/pixelHeight:\s*(\d+)/.exec(out)?.[1]);
    return w && h ? { w, h } : null;
  } catch {
    return null;
  }
}
