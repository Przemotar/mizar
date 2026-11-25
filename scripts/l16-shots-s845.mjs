#!/usr/bin/env node
/**
 * l16-shots-s845.mjs — the three L16 screens, shot IN THE APP: a parked message with an image
 * attached (point 1), Claude Code's tip line under the live status (point 3), and a three-character
 * edit inside a long wrapped line (point 4).
 *
 * Same seam as `model-change-shots-s845.mjs` and `auq-card-shots.mjs`: the BUILT bundle behind a
 * mocked Tauri IPC, driven through the app's own paths — a real `paste` event carrying a real PNG
 * for the attachment, the PTY backlog the hidden parser buffer replays for the tip, the
 * `claude-stream` channel for the Edit. No `claude` is spawned and no launcher instance is touched.
 *
 *   node scripts/l16-shots-s845.mjs [--label before|after] [--out <dir>] [--port N]
 *
 * Per O15 these are Chromium renders of the built UI, not photographs of the running window.
 * Exit 0 = every shot rendered with no page error; the script also PRINTS what it measured
 * (the composer's chip text, the tip text, and the `<ins>`/`<del>` fragments of the diff), because
 * an image nobody reads is not evidence.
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
const OUT = resolve(arg("out", join(LAUNCHER, "screenshots", "s845-l16")));
const PORT = parseInt(arg("port", "14996"), 10);

if (!existsSync(join(DIST, "index.html"))) {
  console.error(`l16-shots: no built bundle at ${DIST}. Run \`npx vite build\` first.`);
  process.exit(3);
}
mkdirSync(OUT, { recursive: true });

const require_ = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require_("playwright-core"));
} catch {
  console.error("l16-shots: playwright-core is not installed in the launcher's node_modules.");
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

// A 3x2 PNG, base64 — the smallest thing that still renders as a picture in the chip, so the
// BEFORE shot can show the thumbnail the owner asked to stop seeing over a parked row.
const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAADZSiLoAAAAHElEQVQI12P8//8/AzbAxIAH" +
  "jEqOSo5KjkoOAGGvBQCbhQabAAAAAElFTkSuQmCC";

// The owner's 11:03 line pair: `- **When**` became `16. **When**` at the start of a long line.
const OPS_OLD =
  "- **When** a fork is taste rather than mechanics, put it to him as two or three built" +
  " variants with a recommendation, never as an open question, because an open question hands the" +
  " work back and a variant drop hands him a choice he can make in one look.";
const OPS_NEW = OPS_OLD.replace("- **When**", "16. **When**");

// The PTY screen the hidden parser buffer replays: Claude Code's spinner and, under it, its own
// tip row. Verbatim shapes from `tests/fixtures/pty-screens/composer-ghost-…-tmux.raw`.
const PTY_SCREEN =
  "[2J[H" +
  "❯ Do not use any tool.\r\n" +
  "\r\n" +
  "✽ Newspapering… (12s · ↓ 340 tokens · thinking with medium effort)\r\n" +
  "  ⎿  Tip: Use /memory to view and manage Claude memory\r\n";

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
  window.__ptyBacklog = "";
  let sessionCounter = 0;
  const invokeMap = {
    auth_check: () => ({ authenticated: true }),
    list_agents: () => agents,
    spawn_session: (args) => ({ session_id: "mock-sess-" + (++sessionCounter), agent_id: args.agentId, working_dir: "/mock/" + args.agentId, spawned_at: new Date().toISOString() }),
    write_session: () => null,
    write_session_protocol: () => null,
    pty_send_keys: () => null,
    pty_resize: () => null,
    read_session_backlog: () => ({ data: window.__ptyBacklogPlanted || window.__ptyBacklog, last_seq: 0 }),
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
    cc_default_effort: (args) => ({ level: "medium", from_model: (args && args.model) || null }),
    save_pty_capture: () => "/mock/capture.txt",
    // The paste path: the bytes are written to a file and the composer is handed its path.
    save_clipboard_image: () => "/mock/clipboard-shot.png",
    // The chip's own thumbnail reader (and the sent bubble's).
    read_file_base64: () => ({ mime: "image/png", data: "${PNG_B64}" }),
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

const EDIT_LINES = [
  JSON.stringify({
    type: "assistant",
    message: {
      id: "msg_edit",
      role: "assistant",
      model: "claude-fable-5-1",
      content: [
        { type: "text", text: "Renumbering the rule." },
        {
          type: "tool_use",
          id: "tu_edit",
          name: "Edit",
          input: { file_path: "/mock/alpha/preferences/ops.md", old_string: OPS_OLD, new_string: OPS_NEW },
        },
      ],
    },
  }),
  JSON.stringify({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_edit", content: "The file has been updated." }] },
  }),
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
const say = (m) => console.log(`l16-shots[${LABEL}]: ${m}`);

/** One page with a live pane, the app's own boot path. */
async function openPane(theme, extraLocalStorage = "") {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
  await ctx.addInitScript(MOCK);
  await ctx.addInitScript(`
    window.localStorage.setItem("theme", "${theme}");
    window.localStorage.setItem("cl-onboarding-dismissed-v1", "true");
    ${extraLocalStorage}
  `);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  const row = page.getByText("alpha", { exact: true });
  await ((await row.count()) > 1 ? row.nth(1) : row.first()).click({ force: true });
  await page.waitForTimeout(800);
  return { ctx, page, errors };
}

for (const theme of ["dark", "light"]) {
  // ---------------------------------------------------------------- point 1: parked attachments
  {
    const { ctx, page, errors } = await openPane(theme);
    const box = page.locator("textarea").first();
    await box.fill("look at this screenshot");
    // A REAL paste event carrying a real PNG — the app's own `onPaste` path, not a store poke.
    await page.evaluate(async (b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], "shot.png", { type: "image/png" });
      const dt = new DataTransfer();
      dt.items.add(file);
      const ta = document.querySelector("textarea");
      ta.focus();
      ta.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, PNG_B64);
    await page.waitForTimeout(700);
    const composer = await page.$(".lc-pane-input");
    if (composer) await composer.screenshot({ path: join(OUT, `${LABEL}-1a-composer-with-image-${theme}.png`) });
    say(`${theme} 1a composer chips: ${(await page.$$eval("[data-testid='attachment-chip']", (n) => n.map((e) => e.textContent.trim()))).join(" | ") || "(none)"}`);

    await page.click("[data-testid='park-button']");
    await page.waitForTimeout(500);
    const composer2 = await page.$(".lc-pane-input");
    if (composer2) await composer2.screenshot({ path: join(OUT, `${LABEL}-1b-parked-row-${theme}.png`) });
    const chip = await page.$$eval("[data-testid='waiting-room-attachments']", (n) => n.map((e) => e.textContent.trim()));
    const thumbs = await page.$$eval("[data-testid='attachment-thumb']", (n) => n.length);
    say(`${theme} 1b parked row: chip=${chip.join("|") || "(none)"} · thumbnails still on screen=${thumbs}`);
    if (errors.length) { console.error(`l16-shots: ${theme} point 1 page errors: ${errors.join(" | ")}`); failed = true; }
    await ctx.close();
  }

  // ------------------------------------------------------------------------ point 3: spinner tip
  for (const tipsOn of [false, true]) {
    // The hidden parser buffer replays the PTY backlog when the pane mounts, and the spinner line
    // in it ARMS the turn (StreamView, s837 point 29) - so this is the app's own path from the
    // terminal screen to the row. The backlog is planted in the INIT script: a page that reloads
    // after it was set would come back with an empty one.
    const { ctx, page, errors } = await openPane(
      theme,
      `window.localStorage.setItem("claude-launcher:spinner-tips", "${tipsOn ? 1 : 0}");
       window.__ptyBacklogPlanted = ${JSON.stringify(PTY_SCREEN)};`,
    );
    await page.waitForTimeout(2500);
    const spinner = await page.$("[data-testid='spinner-row']");
    if (spinner && tipsOn) await spinner.screenshot({ path: join(OUT, `${LABEL}-3-spinner-tip-on-${theme}.png`) });
    if (spinner && !tipsOn) await spinner.screenshot({ path: join(OUT, `${LABEL}-3-spinner-tip-off-${theme}.png`) });
    const tip = await page.$$eval("[data-testid='spinner-tip']", (n) => n.map((e) => e.textContent.trim()));
    say(`${theme} 3 tips=${tipsOn ? "on" : "off"} · spinner row present=${Boolean(spinner)} · tip=${tip.join("|") || "(none)"}`);
    if (errors.length) { console.error(`l16-shots: ${theme} point 3 page errors: ${errors.join(" | ")}`); failed = true; }
    await ctx.close();
  }

  // ------------------------------------------------------------------- point 4: intra-line diff
  {
    const { ctx, page, errors } = await openPane(
      theme,
      `window.localStorage.setItem("claude-launcher:expand-diffs", "1");`,
    );
    for (const line of EDIT_LINES) {
      await page.evaluate((l) => window.__mockEmit("claude-stream:mock-sess-1", { type: "stdout", line: l }), line);
      await page.waitForTimeout(250);
    }
    await page.waitForTimeout(1200);
    const diff = await page.$("[data-testid='diff-view']");
    if (diff) {
      await diff.screenshot({ path: join(OUT, `${LABEL}-4-word-diff-${theme}.png`) });
    } else {
      console.error(`l16-shots: ${theme}: no diff-view on screen`);
      failed = true;
    }
    const marks = await page.$$eval("[data-testid='diff-view'] ins, [data-testid='diff-view'] del", (n) =>
      n.map((e) => `${e.tagName.toLowerCase()}:${JSON.stringify(e.textContent)}`),
    );
    say(`${theme} 4 marked fragments (${marks.length}): ${marks.slice(0, 6).join(" ") || "(none)"}`);
    await page.screenshot({ path: join(OUT, `${LABEL}-4-pane-${theme}.png`) });
    if (errors.length) { console.error(`l16-shots: ${theme} point 4 page errors: ${errors.join(" | ")}`); failed = true; }
    await ctx.close();
  }
}

await browser.close();
server.close();
say(failed ? "one or more states failed" : `every state rendered → ${OUT}`);
process.exit(failed ? 1 : 0);
