#!/usr/bin/env node
/**
 * settings-shots-s829.mjs — visual acceptance of the settings SCREEN (s829 backlog item 7).
 *
 * WHY. The screen's claims are layout claims: a nav rail that collapses, a reading column that does
 * not run to 960px, an "unknown" state that reads as unknown and not as a disabled "no". jsdom has
 * no layout engine and cannot settle any of them. This drives the BUILT bundle (`dist/`, the same
 * artifact `tauri build` embeds) in Chromium behind the mocked Tauri IPC seam `render-audit.mjs`
 * has used since s382 — identical React, identical CSS, a different webview engine. Font
 * rasterisation and WKWebView-only CSS bugs stay out of what these shots can settle.
 *
 * It never spawns a `claude` session: the two hook states are REPLAYED through `hook_status`, which
 * is exactly where the honesty difference lives (null = not read, an object = read).
 *
 * Usage: node scripts/settings-shots-s829.mjs [--out <dir>] [--chrome <path>]
 * Exit 0 = every shot rendered with no pageerror and no ErrorBoundary crash.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, mkdirSync } from "node:fs";
import { join, extname, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = dirname(fileURLToPath(import.meta.url));
const LAUNCHER = resolve(__dirname, "..");
const DIST = join(LAUNCHER, "dist");

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const OUT = resolve(arg("out", join(LAUNCHER, "screenshots", "s829-settings")));
mkdirSync(OUT, { recursive: true });

if (!existsSync(join(DIST, "index.html"))) {
  console.error(`settings-shots: no built bundle at ${DIST}. Run \`pnpm build\` first.`);
  process.exit(3);
}

const { chromium } = createRequire(join(LAUNCHER, "package.json"))("playwright-core");
const CHROME =
  arg("chrome", null) ??
  process.env.LC_CHROME ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync(CHROME)) {
  console.error(`settings-shots: no browser at ${CHROME}. Pass --chrome <path> or set LC_CHROME.`);
  process.exit(3);
}

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".png": "image/png", ".json": "application/json" };
const server = createServer(async (req, res) => {
  let p = req.url.split("?")[0];
  if (p === "/") p = "/index.html";
  try {
    const data = await readFile(join(DIST, p));
    res.writeHead(200, { "Content-Type": MIME[extname(p)] ?? "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(await readFile(join(DIST, "index.html")));
  }
});
await new Promise((ok) => server.listen(14992, ok));
const BASE = "http://localhost:14992/";

/**
 * The Tauri mock. `hook_status` / `read_permissions_log` answer from `window.__mockHook` so a shot
 * can pick the READ state or the NOT-READ state — the whole point of the honesty pass.
 */
const MOCK = `
(() => {
  let cbId = 0;
  const listeners = [];
  const agents = [
    { id: "alpha", label: "alpha", working_dir: "projects/alpha", locked: false, default_model: "opus-5", default_permission: "on", default_effort: "auto", default_view_mode: "summarized" },
  ];
  const invokeMap = {
    auth_check: () => ({ authenticated: true }),
    list_agents: () => agents,
    list_resumable_sessions: () => [],
    search_sessions: () => [],
    read_prompts_library: () => [],
    list_worktrees: () => [],
    list_slash_commands: () => [],
    get_observability_log: () => [],
    list_observability_sessions: () => [],
    read_usage_log_recent: () => [],
    list_subagents: () => [],
    read_quota_state: () => null,
    claude_account: () => ({ email: "operator@example.com", plan: "Max" }),
    repo_freshness: () => ({ status: "current", commits_behind: 0 }),
    build_freshness: () => ({ status: "current" }),
    get_runtime_diagnostics: () => ({ launcher_version: "0.1.1", platform: "macos", claude_binary_found: true, claude_binary_path: "/usr/local/bin/claude", cwd: "/mock", config_paths: [], agent_count: 1 }),
    read_agent_claude_md_info: () => null,
    hook_status: () => window.__mockHook ?? null,
    read_permissions_log: () => window.__mockHookLog ?? null,
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (event, id) => {
      const i = listeners.findIndex((l) => l.event === event && l.handlerId === id);
      if (i >= 0) listeners.splice(i, 1);
    },
  };
  window.__mockUnhandled = [];
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    plugins: {},
    transformCallback: (cb) => { const id = ++cbId; window["_" + id] = cb; return id; },
    invoke: (cmd, args = {}) => {
      if (cmd === "plugin:event|listen") { listeners.push({ event: args.event, handlerId: args.handler }); return Promise.resolve(++cbId); }
      if (cmd === "plugin:event|unlisten") return Promise.resolve(null);
      if (cmd.startsWith("plugin:window|")) {
        if (cmd.endsWith("is_maximized")) return Promise.resolve(false);
        if (cmd.endsWith("theme")) return Promise.resolve("dark");
        return Promise.resolve(null);
      }
      if (cmd.startsWith("plugin:")) return Promise.resolve(null);
      if (invokeMap[cmd]) { try { return Promise.resolve(invokeMap[cmd](args)); } catch (e) { return Promise.reject(e); } }
      window.__mockUnhandled.push(cmd);
      return Promise.resolve(null);
    },
  };
})();
`;

/** A hook state that WAS read — script on disk, not yet registered, with two logged decisions. */
const HOOK_READ = {
  script_installed: true,
  script_path: "/Users/operator/.claude/claude-launcher-hook.py",
  settings_entry: false,
  settings_path: "/Users/operator/.claude/settings.json",
  server_port: 1436,
  audit_log_path: "/Users/operator/.claude/launcher-permissions.log",
};
const HOOK_LOG = [
  { ts: "epoch:1757700000", request_id: "r1", tool_name: "Bash", tool_input: {}, decision: "allow", duration_ms: 820 },
  { ts: "epoch:1757699400", request_id: "r2", tool_name: "Write", tool_input: {}, decision: "deny", duration_ms: 4100 },
];

const browser = await chromium.launch({ executablePath: CHROME });
const log = [];

/**
 * Open Settings through `lc-open-settings` — the app's own event (the `/config` slash command and
 * Ctrl+, both land on it, `App.tsx:763`). A DOM hunt for the gear would make the shot's subject
 * depend on button geometry, which the s829 subagent-viewer shot already proved is not evidence.
 */
async function openSettings(page, tabLabel) {
  const opened = await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("lc-open-settings"));
    return "lc-open-settings";
  });
  await page.waitForTimeout(500);
  const present = await page.locator("[data-testid='settings-screen']").count();
  if (!present) return `ASSERT-FAIL settings screen did not open (${opened})`;
  if (tabLabel) {
    await page.evaluate((label) => {
      const nav = document.querySelector("nav[aria-label='Settings sections']");
      for (const b of nav?.querySelectorAll("button") ?? []) {
        if ((b.textContent || "").trim().startsWith(label)) b.click();
      }
    }, tabLabel);
    await page.waitForTimeout(400);
  }
  const heading = await page.locator("[data-testid='settings-screen'] h2").first().innerText().catch(() => "");
  return `${opened} · panel="${heading.trim()}"`;
}

async function shot(name, { width = 1440, height = 900, theme = "dark", tab = null, hook = null, hookLog = null } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme === "dark" ? "dark" : "light", deviceScaleFactor: 2 });
  await ctx.addInitScript(MOCK);
  await ctx.addInitScript(`
    window.localStorage.setItem("theme", ${JSON.stringify(theme)});
    window.localStorage.setItem("cl-theme-variant-v1", ${JSON.stringify(theme === "dark" ? "dark-stone" : "light-stone")});
    window.localStorage.setItem("cl-onboarding-dismissed-v1", "true");
    window.localStorage.setItem("lc-default-model", "haiku");
    window.localStorage.setItem("lc-default-effort", "high");
    window.__mockHook = ${JSON.stringify(hook)};
    window.__mockHookLog = ${JSON.stringify(hookLog)};
  `);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(700);
  const note = await openSettings(page, tab);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(OUT, name + ".png") });
  const crashed = await page.locator("h1", { hasText: "Render error" }).count().then((n) => n > 0).catch(() => false);
  await ctx.close();
  const ok = errors.length === 0 && !crashed && !note.includes("ASSERT-FAIL");
  log.push({ name, ok, note });
  console.log((ok ? "✓" : "✗") + " " + name, crashed ? "ERRORBOUNDARY-CRASH" : "", errors.length ? "PAGEERRORS:" + errors[0].slice(0, 140) : "", "| " + note);
}

await shot("s1-attention-dark-wide", { tab: "Attention" });
await shot("s2-appearance-light-wide", { theme: "light", tab: "Appearance" });
await shot("s3-new-sessions-dark-wide", { tab: "New sessions" });
await shot("s4-interface-light-wide", { theme: "light", tab: "Interface" });
await shot("s5-messages-dark-wide", { tab: "Messages" });
await shot("s6-hook-unknown-dark-wide", { tab: "Tool approval", hook: null, hookLog: null });
await shot("s7-hook-read-light-wide", { theme: "light", tab: "Tool approval", hook: HOOK_READ, hookLog: HOOK_LOG });
await shot("s8-attention-dark-narrow", { width: 820, height: 760, tab: "Attention" });
await shot("s9-hook-read-dark-narrow", { width: 820, height: 760, tab: "Tool approval", hook: HOOK_READ, hookLog: HOOK_LOG });
await shot("s10-appearance-light-narrow", { width: 820, height: 760, theme: "light", tab: "Appearance" });

await browser.close();
server.close();
const failed = log.filter((l) => !l.ok);
console.log(`\n${log.length - failed.length}/${log.length} shots clean → ${OUT}`);
process.exit(failed.length ? 1 : 0);
