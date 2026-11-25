#!/usr/bin/env node
/**
 * model-change-shots-s845.mjs — what a `/model` + `/effort` change looks like in the pane, and what
 * the bottom bar says about it, shot IN THE APP.
 *
 * s845 L14 (owner screenshot, 08:48). The rows replayed here are COPIED VERBATIM out of his own
 * pane transcript — CC 2.1.273, the author's own project directory, session a171d5ad,
 * rows 2243-2249 (06:44:37Z-06:44:54Z) — and the sequence keeps his timing: the `/model` change
 * lands and NO assistant row follows for the next four minutes, which is the screen he photographed.
 *
 * Same seam as `auq-card-shots.mjs`: the built bundle behind a mocked Tauri IPC, fed on the
 * `claude-stream:<sid>` channel the Rust transcript tail feeds live. No `claude` is spawned and no
 * launcher instance is touched.
 *
 *   node scripts/model-change-shots-s845.mjs [--label before|after] [--out <dir>] [--port N]
 *
 * `--label before` also makes the mocked `cc_default_effort` answer with a bare STRING, which is
 * what that command returned before this batch — otherwise the BEFORE build would be shot while
 * being fed a shape it never received.
 * Exit 0 = every shot rendered with no page error.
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
const LABEL = arg("label", "after");
const OUT = resolve(arg("out", join(LAUNCHER, "screenshots", "s845-model-change")));
const PORT = parseInt(arg("port", "14994"), 10);

if (!existsSync(join(DIST, "index.html"))) {
  console.error(`model-change-shots: no built bundle at ${DIST}. Run \`npx vite build\` first.`);
  process.exit(3);
}
mkdirSync(OUT, { recursive: true });

const require_ = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require_("playwright-core"));
} catch {
  console.error("model-change-shots: playwright-core is not installed in the launcher's node_modules.");
  process.exit(3);
}
function resolveBrowser() {
  const explicit = process.env.CHROME_PATH ?? arg("chrome", null);
  if (explicit) return explicit;
  for (const p of [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ]) {
    if (existsSync(p)) return p;
  }
  return null;
}

// His `~/.claude/settings.json` at the time of the scar: `effortLevel: medium` at the top level and
// a per-model `modelSettings.claude-opus-5.effortLevel` of high, which is what Claude Code applied
// the moment he switched to Opus.
const EFFORT_MOCK =
  LABEL === "before"
    ? `cc_default_effort: () => "medium",`
    : `cc_default_effort: (args) => (args && args.model === "claude-opus-5"
        ? { level: "high", from_model: "claude-opus-5" }
        : { level: "medium", from_model: args && args.model ? args.model : null }),`;

const MOCK = `
(() => {
  const agents = [
    { id: "alpha", label: "alpha", working_dir: "projects/alpha", locked: false, default_model: "fable-5-1", default_permission: "on", default_effort: "auto" },
  ];
  let cbId = 0;
  const listeners = [];
  window.__mockEmit = (eventName, payload) => {
    let n = 0;
    for (const l of listeners) {
      if (l.event === eventName && typeof window["_" + l.handlerId] === "function") {
        window["_" + l.handlerId]({ event: eventName, id: l.handlerId, payload });
        n++;
      }
    }
    return n;
  };
  let sessionCounter = 0;
  const invokeMap = {
    auth_check: () => ({ authenticated: true }),
    list_agents: () => agents,
    spawn_session: (args) => ({ session_id: "mock-sess-" + (++sessionCounter), agent_id: args.agentId, working_dir: "/mock/" + args.agentId, spawned_at: new Date().toISOString() }),
    write_session: () => null,
    write_session_protocol: () => null,
    pty_send_keys: () => null,
    pty_resize: () => null,
    read_session_backlog: () => ({ data: "", last_seq: 0 }),
    close_session: () => null,
    list_resumable_sessions: () => [],
    search_sessions: () => [],
    read_prompts_library: () => [],
    list_worktrees: () => [],
    list_slash_commands: () => [],
    get_observability_log: () => [],
    list_observability_sessions: () => [],
    read_usage_log_recent: () => [],
    list_subagents: () => [],
    subagent_usage: () => null,
    read_quota_state: () => null,
    read_agent_claude_md_info: () => null,
    git_status_dir: () => ({ branch: "master", modified: 0, added: 0, is_worktree: false }),
    cc_default_model: () => "claude-fable-5-1",
    ${EFFORT_MOCK}
    save_pty_capture: () => "/mock/capture.txt",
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
    invoke: (cmd, args = {}) => {
      if (cmd === "plugin:event|listen") { listeners.push({ event: args.event, handlerId: args.handler }); return Promise.resolve(++cbId); }
      if (cmd === "plugin:event|unlisten") return Promise.resolve(null);
      if (cmd.startsWith("plugin:window|")) {
        if (cmd.endsWith("is_maximized")) return Promise.resolve(false);
        if (cmd.endsWith("theme")) return Promise.resolve("dark");
        return Promise.resolve(null);
      }
      if (cmd.startsWith("plugin:")) return Promise.resolve(null);
      if (invokeMap[cmd]) return Promise.resolve(invokeMap[cmd](args));
      return Promise.resolve(null);
    },
  };
})();
`;

const CAVEAT =
  "<local-command-caveat>Caveat: The messages below were generated by the user while running local commands. DO NOT respond to these messages or otherwise consider them in your response unless the user explicitly asks you to.</local-command-caveat>";
const userRow = (content) =>
  JSON.stringify({ type: "user", isMeta: true, message: { role: "user", content } });

// The session was answering on Fable 5.1 at medium before he touched anything (his rows up to 2242).
const LINES = [
  JSON.stringify({
    type: "assistant",
    effort: "medium",
    perTurnEffort: null,
    message: {
      id: "msg_before",
      role: "assistant",
      model: "claude-fable-5-1",
      content: [{ type: "text", text: "Understood - I will start with the measurement." }],
      usage: { input_tokens: 42_000, output_tokens: 300 },
    },
  }),
  userRow(CAVEAT),
  userRow(
    "<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args>claude-opus-5</command-args>",
  ),
  userRow(
    "<local-command-stdout>Set model to `Opus 5` and saved as your default for new sessions</local-command-stdout>",
  ),
  userRow(CAVEAT),
  userRow(
    "<command-name>/effort</command-name>\n            <command-message>effort</command-message>\n            <command-args>medium</command-args>",
  ),
  userRow(
    "<local-command-stdout>Set effort level to medium (saved as your default for new sessions): Balanced approach with standard implementation and testing</local-command-stdout>",
  ),
];

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".json": "application/json" };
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
await new Promise((ok) => server.listen(PORT, ok));

const exe = resolveBrowser();
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
let failed = false;

for (const theme of ["dark", "light"]) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
  await ctx.addInitScript(MOCK);
  await ctx.addInitScript(`
    window.localStorage.setItem("theme", "${theme}");
    window.localStorage.setItem("cl-onboarding-dismissed-v1", "true");
  `);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  await page.evaluate((t) => {
    if (t === "dark") document.documentElement.classList.add("dark");
    else document.documentElement.classList.remove("dark");
  }, theme);
  const row = page.getByText("alpha", { exact: true });
  await ((await row.count()) > 1 ? row.nth(1) : row.first()).click({ force: true });
  await page.waitForTimeout(700);
  for (const line of LINES) {
    await page.evaluate(
      (l) => window.__mockEmit("claude-stream:mock-sess-1", { type: "stdout", line: l }),
      line,
    );
    await page.waitForTimeout(150);
    // The four-minute hole: the model has just changed, no assistant row has answered yet, and the
    // effort now in force is the one Claude Code takes from his per-model setting. That is the
    // state of his 08:48 screenshot, so it gets its own shot of the bar.
    if (line.includes("Set model to")) {
      await page.waitForTimeout(700);
      const mid = await page.$(".lc-pane-status");
      if (mid) {
        await mid.screenshot({ path: join(OUT, `${LABEL}-bottom-bar-after-model-${theme}.png`) });
        console.log(
          `model-change-shots: ${theme} - bar right after /model: ${(await mid.textContent()).trim()}` +
            ` | effort hover: ${await page.getAttribute(".psl-opt.f-effort [title]", "title").catch(() => "n/a")}`,
        );
      }
    }
  }
  await page.waitForTimeout(800);
  const panePath = join(OUT, `${LABEL}-pane-${theme}.png`);
  await page.screenshot({ path: panePath });
  const bar = await page.$(".lc-pane-status");
  if (bar) {
    await bar.screenshot({ path: join(OUT, `${LABEL}-bottom-bar-${theme}.png`) });
    console.log(`model-change-shots: ${theme} — bottom bar reads: ${(await bar.textContent()).trim()}`);
  } else {
    console.error(`model-change-shots: ${theme}: no .lc-pane-status on screen`);
    failed = true;
  }
  console.log(`model-change-shots: ${theme} — pane → ${panePath}`);
  if (errors.length) {
    console.error(`model-change-shots: ${theme}: page errors: ${errors.join(" | ")}`);
    failed = true;
  }
  await ctx.close();
}

await browser.close();
server.close();
process.exit(failed ? 1 : 0);
