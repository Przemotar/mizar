#!/usr/bin/env node
/**
 * rebuild-shots-s830.mjs — visual acceptance of the T1742 self-rebuild flow (four states).
 *
 * WHY a shot and not only vitest: the claims here are LAYOUT claims. The panel hangs off a 10px chip
 * in a dense app bar, so "does the popover stay on screen", "is the transcript readable as a
 * transcript", and "does a failure read as a failure before the words are read" are exactly what
 * jsdom cannot settle. The vitest file next to it pins the flow (build → result → install); this
 * pins what the operator sees.
 *
 * It builds nothing and swaps nothing: the Tauri seam is mocked, `rebuild_launcher` streams canned
 * transcript lines through a real `Channel` (the same `onmessage` path production uses), and
 * `install_rebuilt` resolves without touching a file.
 *
 * Usage: node scripts/rebuild-shots-s830.mjs [--out <dir>] [--chrome <path>]
 * Exit 0 = every state rendered, asserted and screenshotted with no pageerror.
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
const OUT = resolve(arg("out", join(LAUNCHER, "screenshots", "s830-rebuild")));
mkdirSync(OUT, { recursive: true });

if (!existsSync(join(DIST, "index.html"))) {
  console.error(`rebuild-shots: no built bundle at ${DIST}. Run \`pnpm build\` first.`);
  process.exit(3);
}
const { chromium } = createRequire(join(LAUNCHER, "package.json"))("playwright-core");
const CHROME =
  arg("chrome", null) ??
  process.env.LC_CHROME ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync(CHROME)) {
  console.error(`rebuild-shots: no browser at ${CHROME}. Pass --chrome <path> or set LC_CHROME.`);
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
await new Promise((ok) => server.listen(14994, ok));
const BASE = "http://localhost:14994/";

/** Transcript lines shaped like the real thing (a cargo build's stderr is where the progress is). */
const TRANSCRIPT = [
  "$ pnpm build",
  "vite v8.0.9 building for production...",
  "✓ 2417 modules transformed.",
  "dist/assets/index-7f3c9a1b.js   1,842.06 kB │ gzip: 512.44 kB",
  "✓ built in 4.81s",
  "$ pnpm tauri build --bundles app",
  "   Compiling claude-launcher v0.1.0 (…/tools/claude-launcher/src-tauri)",
  "    Finished `release` profile [optimized] target(s) in 3m 21s",
  "    Bundling Mizar.app (…/target/release/bundle/macos/Mizar.app)",
];
const FAILURE = [
  "$ pnpm build",
  "src/components/top-bar/RebuildPanel.tsx:44:7 - error TS2304: Cannot find name 'setPhse'.",
  "Found 1 error in src/components/top-bar/RebuildPanel.tsx:44",
  "ELIFECYCLE  Command failed with exit code 2.",
];

const MOCK = `
(() => {
  let cbId = 0;
  const listeners = [];
  const invokeMap = {
    auth_check: () => ({ authenticated: true }),
    list_agents: () => [],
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
    // THE seam under test: a stale build with real-looking commit subjects.
    build_freshness: () => ({
      status: "stale",
      commits_behind: 3,
      recent: [
        "7fe4892 launcher: self-rebuild from the stale-build banner (T1742)",
        "341ca90 launcher: acceptant isolation rule",
        "11bd55b launcher: resume guard reads Claude Code's process registry",
      ],
    }),
    pending_update: () => null,
    confirm_launch_ok: () => true,
    read_agent_claude_md_info: () => null,
    hook_status: () => null,
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (event, id) => {
      const i = listeners.findIndex((l) => l.event === event && l.handlerId === id);
      if (i >= 0) listeners.splice(i, 1);
    },
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    plugins: {},
    transformCallback: (cb) => { const id = ++cbId; window["_" + id] = cb; return id; },
    unregisterCallback: () => {},
    invoke: (cmd, args = {}) => {
      if (cmd === "rebuild_launcher") {
        // The panel's own handler, driven exactly as production drives it.
        const emit = (ev) => args.onProgress.onmessage(ev);
        emit({ kind: "started", sourceDir: "/Repo/projects/alpha/tools/claude-launcher", gitRef: "master@7fe4892", logPath: "~/Library/Application Support/com.ptarkowski.coorbit/rebuild-1757764800.log" });
        for (const text of window.__lines) {
          if (text.startsWith("$ ")) emit({ kind: "step", name: text.slice(2) });
          else emit({ kind: "line", text });
        }
        if (window.__mode === "fail") return Promise.reject("\`pnpm build\` exited 2");
        if (window.__mode === "hang") return new Promise(() => {});
        return Promise.resolve({ artifact: "/Repo/…/bundle/macos/Mizar.app", log_path: "~/Library/…/rebuild-1757764800.log", git_ref: "master@7fe4892" });
      }
      if (cmd === "install_rebuilt") return new Promise(() => {}); // the real one restarts the app
      if (cmd === "plugin:event|listen") { listeners.push({ event: args.event, handlerId: args.handler }); return Promise.resolve(++cbId); }
      if (cmd === "plugin:event|unlisten") return Promise.resolve(null);
      if (cmd.startsWith("plugin:window|")) {
        if (cmd.endsWith("is_maximized")) return Promise.resolve(false);
        if (cmd.endsWith("theme")) return Promise.resolve("dark");
        return Promise.resolve(null);
      }
      if (cmd.startsWith("plugin:")) return Promise.resolve(null);
      if (invokeMap[cmd]) { try { return Promise.resolve(invokeMap[cmd](args)); } catch (e) { return Promise.reject(e); } }
      return Promise.resolve(null);
    },
  };
})();
`;

const browser = await chromium.launch({ executablePath: CHROME });
const log = [];

/** Each state carries the claim its shot settles — an unasserted screenshot is a picture. */
async function shot(state, { theme = "dark", mode = "hang", lines = TRANSCRIPT, open = true, commits = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme === "dark" ? "dark" : "light", deviceScaleFactor: 2 });
  await ctx.addInitScript(MOCK);
  await ctx.addInitScript(`
    window.localStorage.setItem("theme", ${JSON.stringify(theme)});
    window.localStorage.setItem("cl-theme-variant-v1", ${JSON.stringify(theme === "dark" ? "dark-stone" : "light-stone")});
    window.localStorage.setItem("cl-onboarding-dismissed-v1", "true");
    window.__mode = ${JSON.stringify(mode)};
    window.__lines = ${JSON.stringify(lines)};
  `);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(BASE, { waitUntil: "networkidle" });
  const chip = page.locator(".lc-rebuild-anchor button").first();
  await chip.waitFor({ timeout: 5000 }).catch(() => {});
  const problems = [];
  if (!(await chip.isVisible().catch(() => false))) problems.push("no stale chip rendered");
  if (open) {
    await chip.click();
    if (commits) await page.getByRole("button", { name: "Show commits" }).click();
    if (mode !== "idle") await page.getByRole("button", { name: "Rebuild & update" }).click();
    await page.waitForTimeout(500);
  }

  const panel = page.locator(".lc-rebuild-panel");
  const text = open ? await panel.innerText().catch(() => "") : "";
  if (open && !text) problems.push("panel did not open");
  if (open && mode === "idle" && !/Rebuild & update/.test(text)) problems.push("no rebuild button");
  if (open && mode === "hang" && !/error|Compiling/.test(text)) problems.push("transcript not streamed");
  if (open && mode === "fail" && !/Build failed/.test(text)) problems.push("failure not announced");
  if (open && mode === "fail" && !/Open build log/.test(text)) problems.push("no way to the log");
  if (open && mode === "ok" && !/Restarting/.test(text)) problems.push("install state missing");
  // The panel must stay inside the window — a popover clipped off the right edge is unusable.
  if (open) {
    const box = await panel.boundingBox();
    if (box && (box.x < 0 || box.x + box.width > 1440)) problems.push(`panel off-screen (x=${Math.round(box.x)} w=${Math.round(box.width)})`);
  }

  await page.screenshot({ path: join(OUT, `${state}-${theme}.png`) });
  if (open) await panel.screenshot({ path: join(OUT, `${state}-${theme}-panel.png`) }).catch(() => {});
  await ctx.close();
  const ok = errors.length === 0 && problems.length === 0;
  log.push({ state, ok, problems });
  console.log(`${ok ? "✓" : "✗"} ${state}/${theme} ${problems.join("; ")}${errors.length ? " PAGEERROR:" + errors[0].slice(0, 140) : ""}`);
}

await shot("1-chip", { open: false });
await shot("2-popover", { mode: "idle", commits: true });
await shot("3-progress", { mode: "hang" });
await shot("4-done", { mode: "ok" });
await shot("5-failed", { mode: "fail", lines: FAILURE });
await shot("2-popover", { mode: "idle", theme: "light" });

await browser.close();
server.close();
const failed = log.filter((l) => !l.ok);
console.log(`\n${log.length - failed.length}/${log.length} states clean → ${OUT}`);
process.exit(failed.length ? 1 : 0);
