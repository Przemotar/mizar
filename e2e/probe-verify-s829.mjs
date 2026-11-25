#!/usr/bin/env node
/**
 * probe-verify-s829.mjs — the two MEASUREMENTS `state-shots-s829.mjs` raised but could not settle.
 *
 * A screenshot proves a state; it does not prove a ratio or a tooltip. Both questions below came out
 * of the shot run and each would otherwise have been reported as a defect on one observation:
 *
 *  1. THE DRAG RATIO. In `f-pane-boundary-dragged-dark` the handle moved 438 px for a 260 px mouse
 *     move and the store recorded `cols:[12,88]` — two numbers that do not agree with each other
 *     either. One drag cannot tell "the drag is amplified" from "the drag hit a min-size clamp and
 *     snapped". So: drag several distances and print mouse-delta vs handle-delta vs stored split.
 *
 *  2. THE QUOTA TOOLTIP. `stale` and `absent` render the SAME pixels (`5h: ? 7d: ?`), so the only
 *     thing that distinguishes them is the `title`. Print it, verbatim, for all three states — if
 *     the two unknowns carry the same sentence, the widget cannot answer "why is this a ?" and that
 *     IS a defect; if they differ, the identical pixels are a deliberate design, not a bug.
 *
 * Prints measurements only — no verdict, no exit code to read as one. Usage: node e2e/probe-verify-s829.mjs
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, extname, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = dirname(fileURLToPath(import.meta.url));
const LAUNCHER = resolve(__dirname, "..");
const DIST = join(LAUNCHER, "dist");
const CHROME = process.env.LC_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync(join(DIST, "index.html")) || !existsSync(CHROME)) {
  console.error("probe-verify: need a built dist/ and a Chrome at LC_CHROME.");
  process.exit(3);
}
const { chromium } = createRequire(join(LAUNCHER, "package.json"))("playwright-core");

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".json": "application/json" };
const server = createServer(async (req, res) => {
  let p = req.url.split("?")[0];
  if (p === "/") p = "/index.html";
  try {
    const d = await readFile(join(DIST, p));
    res.writeHead(200, { "Content-Type": MIME[extname(p)] ?? "application/octet-stream" });
    res.end(d);
  } catch {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(await readFile(join(DIST, "index.html")));
  }
});
await new Promise((ok) => server.listen(14992, ok));

// Same seam as state-shots-s829.mjs, trimmed to what these two questions need.
const MOCK = `
(() => {
  const agents = [
    { id: "alpha", label: "alpha", working_dir: "a/alpha", locked: false, default_model: "opus-5", default_permission: "on", default_effort: "auto" },
    { id: "repo", label: "repo", working_dir: "a/repo", locked: false, default_model: "opus-5", default_permission: "on", default_effort: "auto" },
  ];
  let cbId = 0; const listeners = [];
  window.__mockUnhandled = [];
  let n = 0;
  const map = {
    auth_check: () => ({ authenticated: true }),
    list_agents: () => agents,
    spawn_session: (a) => ({ session_id: "s" + (++n), agent_id: a.agentId, working_dir: "/m", spawned_at: new Date().toISOString() }),
    read_quota_state: () => window.__mockQuota ?? null,
    list_subagents: () => [],
    claude_account: () => ({ email: "x@y.z", plan: "Max" }),
    repo_freshness: () => ({ status: "current", commits_behind: 0 }),
    build_freshness: () => ({ status: "current" }),
    list_resumable_sessions: () => [], search_sessions: () => [],
    read_prompts_library: () => [], list_worktrees: () => [], list_slash_commands: () => [],
    get_observability_log: () => [], list_observability_sessions: () => [], read_usage_log_recent: () => [],
    read_agent_claude_md_info: () => null, write_session: () => null,
    write_session_protocol: () => null, close_session: () => null, pty_send_keys: () => null,
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    plugins: {},
    transformCallback: (cb) => { const id = ++cbId; window["_" + id] = cb; return id; },
    invoke: (cmd, args = {}) => {
      if (cmd === "plugin:event|listen") { listeners.push({ event: args.event, handlerId: args.handler }); return Promise.resolve(++cbId); }
      if (cmd.startsWith("plugin:window|")) return Promise.resolve(cmd.endsWith("theme") ? "dark" : null);
      if (cmd.startsWith("plugin:")) return Promise.resolve(null);
      if (map[cmd]) return Promise.resolve(map[cmd](args));
      window.__mockUnhandled.push(cmd);
      return Promise.resolve(null);
    },
  };
})();
`;

const browser = await chromium.launch({ executablePath: CHROME });

async function newPage(extraInit = "") {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  await ctx.addInitScript(MOCK);
  await ctx.addInitScript(`
    window.localStorage.setItem("theme", "dark");
    window.localStorage.setItem("cl-onboarding-dismissed-v1", "true");
    window.localStorage.removeItem("lc-pane-sizes");
    ${extraInit}
  `);
  const page = await ctx.newPage();
  await page.goto("http://localhost:14992/", { waitUntil: "networkidle" });
  await page.waitForTimeout(700);
  return { ctx, page };
}

async function spawn(page, name) {
  const c = await page.getByText(name, { exact: true }).count();
  await page.getByText(name, { exact: true }).nth(c > 1 ? 1 : 0).click({ force: true });
  await page.waitForTimeout(500);
}

const ONLY = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;
const run = (name) => !ONLY || ONLY === name;

// ---- 1. drag ratio -----------------------------------------------------------------------------
console.log("\n== pane-boundary drag: mouse delta vs handle delta ==");
console.log("(a 1:1 handle follows the mouse; anything else is the finding)");
for (const dx of run("drag") ? [-100, -260, 120] : []) {
  const { ctx, page } = await newPage();
  await spawn(page, "alpha");
  await spawn(page, "repo");
  await page.waitForTimeout(700);
  const sep = page.locator("[role='separator'], [data-panel-resize-handle-id]").first();
  const before = await sep.boundingBox();
  const panes = await page.evaluate(() =>
    [...document.querySelectorAll("[data-panel-id]")].map((e) => Math.round(e.getBoundingClientRect().width)),
  );
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 + dx, before.y + before.height / 2, { steps: 25 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const after = await sep.boundingBox();
  const panesAfter = await page.evaluate(() =>
    [...document.querySelectorAll("[data-panel-id]")].map((e) => Math.round(e.getBoundingClientRect().width)),
  );
  const stored = await page.evaluate(() => localStorage.getItem("lc-pane-sizes"));
  const moved = Math.round(after.x - before.x);
  console.log(
    `  mouse ${String(dx).padStart(5)}px -> handle ${String(moved).padStart(5)}px  ratio ${(moved / dx).toFixed(2)}  ` +
      `panes ${JSON.stringify(panes)} -> ${JSON.stringify(panesAfter)}  stored ${stored}`,
  );
  await ctx.close();
}

// ---- 1b. the SAME boundary moved by KEYBOARD ---------------------------------------------------
//
// The discriminator. `onKey` feeds `resizeBoundary` a FIXED per-press delta, while `move` feeds it
// one measured from the pointer-down origin on every pointermove — but both recompute from the
// `cols` prop, which `onChange` has already advanced. If the keyboard lands in proportion and the
// mouse snaps to the clamp, the delta SOURCE is the bug, not `resizeBoundary`.
if (run("keys")) {
  console.log("\n== pane-boundary moved by keyboard (ArrowLeft), same handle ==");
  for (const presses of [1, 3]) {
    const { ctx, page } = await newPage();
    await spawn(page, "alpha");
    await spawn(page, "repo");
    await page.waitForTimeout(700);
    const sep = page.locator("[role='separator'], [data-panel-resize-handle-id]").first();
    const before = await sep.boundingBox();
    await sep.focus().catch(() => {});
    for (let i = 0; i < presses; i++) {
      await sep.press("ArrowLeft").catch(() => {});
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(400);
    const after = await sep.boundingBox();
    const stored = await page.evaluate(() => localStorage.getItem("lc-pane-sizes"));
    console.log(
      `  ${presses} x ArrowLeft -> handle ${String(Math.round(after.x - before.x)).padStart(5)}px  stored ${stored}`,
    );
    await ctx.close();
  }
}

// ---- 2. quota tooltips -------------------------------------------------------------------------
console.log("\n== app quota gauges: rendered label + the title that must disambiguate them ==");
const QUOTA = {
  absent: null,
  stale: { five_hour_pct: 5.0, five_hour_reset_in: null, seven_day_actual_pct: 11.0, seven_day_expected_pct: 40.0, freshness: "stale", age_seconds: 13000000, last_updated: "2026-04-15T14:18:42" },
  undated: { five_hour_pct: 30.0, five_hour_reset_in: null, seven_day_actual_pct: 40.0, seven_day_expected_pct: 40.0, freshness: "undated", age_seconds: null, last_updated: null },
  fresh: { five_hour_pct: 23.0, five_hour_reset_in: "2:41", seven_day_actual_pct: 48.0, seven_day_expected_pct: 57.0, freshness: "fresh", age_seconds: 240, last_updated: "2026-09-12T19:30:00" },
};
for (const [state, value] of Object.entries(QUOTA)) {
  const { ctx, page } = await newPage(`window.__mockQuota = ${JSON.stringify(value)};`);
  await page.waitForTimeout(1000);
  const found = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("[title]")) {
      const t = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (/^(5h|7d)[:\s]/.test(t) && t.length < 60) out.push({ text: t, title: el.getAttribute("title") });
    }
    return out;
  });
  console.log(`  --- ${state} ---`);
  if (!found.length) console.log("      (no 5h/7d gauge with a title found)");
  for (const f of found) console.log(`      "${f.text}"  title: ${f.title}`);
  await ctx.close();
}

await browser.close();
server.close();
