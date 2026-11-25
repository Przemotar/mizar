#!/usr/bin/env node
/**
 * auq-card-shots.mjs — the AskUserQuestion card, shot IN THE APP, from a REAL captured PTY screen.
 *
 * T1755: the owner's verdict on this card is visual ("brzydkie i zbugowane"), so the BEFORE/AFTER a
 * redesign owes him has to be the card as the launcher draws it — not a detached HTML mock. It runs
 * the BUILT bundle behind the mocked Tauri IPC seam `render-audit.mjs`/`perf-harness.mjs` use,
 * spawns one pane, and writes a captured byte log into that pane's hidden xterm emulator on
 * `session:<sid>` — exactly the channel a live PTY session feeds. The parsers then do what they do
 * live, and the card that appears is the real component with real content.
 *
 * No `claude` is spawned and no launcher instance is touched: the owner's windows stay his.
 *
 *   node scripts/auq-card-shots.mjs [--bytes <file>] [--out <dir>] [--label before|after] [--port N]
 *                                   [--transcript]   # T1755 obs 2: replay the s843 PAYLOAD instead
 *                                                    # of a screen capture (text record + tool_use)
 *
 * Default bytes: `src/lib/tui-fixtures/auq-back-to-back.bytes` (CC 2.1.273, two questions back to
 * back, the first one answered — the s843 shape).
 * Exit 0 = both shots rendered with no page error and the card was found.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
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
const BYTES = resolve(arg("bytes", join(LAUNCHER, "src/lib/tui-fixtures/auq-back-to-back.bytes")));
const LABEL = arg("label", "shot");
const OUT = resolve(arg("out", join(LAUNCHER, "screenshots", "s843-auq-card")));
const PORT = parseInt(arg("port", "14993"), 10);
const TRANSCRIPT = process.argv.includes("--transcript");

if (!existsSync(join(DIST, "index.html"))) {
  console.error(`auq-card-shots: no built bundle at ${DIST}. Run \`npx vite build\` first.`);
  process.exit(3);
}
if (!existsSync(BYTES)) {
  console.error(`auq-card-shots: no byte log at ${BYTES}`);
  process.exit(3);
}
mkdirSync(OUT, { recursive: true });

const require_ = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require_("playwright-core"));
} catch {
  console.error("auq-card-shots: playwright-core is not installed in the launcher's node_modules.");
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

const MOCK = `
(() => {
  const agents = [
    { id: "alpha", label: "alpha", working_dir: "projects/alpha", locked: false, default_model: "opus-5", default_permission: "on", default_effort: "auto" },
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
    cc_default_effort: () => "medium",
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
const screen = readFileSync(BYTES, "utf8");
// T1755 obs 2: `--transcript` replays the s843 interview's own payload instead of a screen capture -
// the fixture's block with the LONGEST preceding message (the shape he photographed at 18:21), as
// the two records Claude Code actually writes: the text first, the tool_use second.
const transcriptLines = (() => {
  if (!TRANSCRIPT) return [];
  const fx = JSON.parse(readFileSync(join(LAUNCHER, "src/lib/tui-fixtures/auq-s843-interview.json"), "utf8"));
  const block = fx.blocks
    .filter((b) => b.input?.questions?.length)
    .sort((a, z) => z.precedingText.length - a.precedingText.length)[0];
  console.log(`auq-card-shots: transcript mode - block ${block.id}, preceding message ${block.precedingText.length} chars`);
  return [
    JSON.stringify({
      type: "assistant",
      message: { id: "msg_text", role: "assistant", model: "claude-opus-4-7", content: [{ type: "text", text: block.precedingText }] },
    }),
    JSON.stringify({
      type: "assistant",
      message: { id: "msg_auq", role: "assistant", model: "claude-opus-4-7", content: [{ type: "tool_use", id: block.id, name: "AskUserQuestion", input: block.input }] },
    }),
  ];
})();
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
  // s822 (render-audit's own note): the app re-adds `.dark` on boot regardless of the stored theme
  // under this mock, so the light shots came out dark. Force the class to the requested theme.
  await page.evaluate((t) => {
    if (t === "dark") document.documentElement.classList.add("dark");
    else document.documentElement.classList.remove("dark");
  }, theme);
  // spawn one pane the way the other shot scripts do: click the project row
  const row = page.getByText("alpha", { exact: true });
  await ((await row.count()) > 1 ? row.nth(1) : row.first()).click({ force: true });
  await page.waitForTimeout(700);
  if (TRANSCRIPT) {
    // T1755 obs 2 - the TRANSCRIPT path, which is where the owner's scar lives: the status text and
    // the question arrive as two separate assistant records (measured: 32/32 of his AskUserQuestion
    // blocks came in a message with no text of its own). Both go down the same channel the Rust
    // transcript tail feeds, in that order.
    await page.evaluate((lines) => {
      for (const line of lines) window.__mockEmit("claude-stream:mock-sess-1", { type: "stdout", line });
    }, transcriptLines);
    await page.waitForTimeout(500);
  } else {
    // feed the captured screen into the pane's hidden emulator, twice: the menu is only parsed from a
    // frame that has SETTLED (s842 obs 25), so the same screen has to be seen a second time.
    for (let i = 0; i < 2; i++) {
      await page.evaluate((chunk) => window.__mockEmit("session:mock-sess-1", { type: "data", chunk }), screen);
      await page.waitForTimeout(400);
    }
  }
  let card;
  try {
    card = await page.waitForSelector('[data-testid="pty-auq-card"]', { timeout: 6000 });
  } catch {
    console.error(`auq-card-shots: ${theme}: no card rendered`);
    failed = true;
    await ctx.close();
    continue;
  }
  const cardPath = join(OUT, `${LABEL}-auq-card-${theme}.png`);
  await card.screenshot({ path: cardPath });
  const panePath = join(OUT, `${LABEL}-pane-${theme}.png`);
  await page.screenshot({ path: panePath });
  const box = await card.boundingBox();
  console.log(`auq-card-shots: ${theme} — card ${Math.round(box.width)}x${Math.round(box.height)} → ${cardPath}`);
  if (errors.length) {
    console.error(`auq-card-shots: ${theme}: page errors: ${errors.join(" | ")}`);
    failed = true;
  }
  await ctx.close();
}

await browser.close();
server.close();
process.exit(failed ? 1 : 0);
