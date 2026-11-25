#!/usr/bin/env node
/**
 * state-shots-s829.mjs — visual acceptance of the s829 launcher passes (worker N).
 *
 * WHY THIS FILE EXISTS. Four workers shipped the 5h usage/limit chip, the app-bar quota widget's
 * honesty states, the subagent strip + viewer and draggable pane boundaries — and every claim rested
 * on jsdom unit tests, which have no layout engine and therefore cannot say whether any of it is
 * LEGIBLE. This driver produces the pixels.
 *
 * WHAT IT IS NOT. It is not the real app. Two measured constraints on this Mac force that:
 *   1. Tauri renders in WKWebView, which does not speak CDP (e2e/CONTRIBUTING.md § Platforms), so the
 *      shipped binary cannot be driven from outside at DOM level on macOS. Structural, not a gap.
 *   2. `screencapture` on this machine answers `could not create image from display` — the agent
 *      process holds no Screen Recording permission — so even a hand-driven window cannot be
 *      photographed from here.
 * So this renders the SAME built bundle (`dist/`, the artifact `tauri build` embeds) in Chromium
 * behind the mocked Tauri IPC seam that `scripts/render-audit.mjs` has used since s382. Identical
 * React, identical CSS, identical component code; a different webview engine. Font rasterisation and
 * WKWebView-only CSS bugs are OUT of what these shots can settle, and the report says so.
 *
 * HOW THE STATES ARE REACHED — replay, never a live session (the owner is at a usage limit):
 *   - the usage chip: a `session:<uuid>` PTY data chunk carrying Claude Code's OWN statusline and,
 *     for the limit state, its OWN banner literal — so `PtyLiveStatus` → `cc-statusline` →
 *     `cc-usage-limit` → the chip runs end to end, the real parse path, no shortcut.
 *   - the quota widget: `read_quota_state` returns the freshness verdicts `quota.rs` emits.
 *   - the subagent strip/viewer: `list_subagents` / `subagent_transcript` are answered from the REAL
 *     `~/.claude/projects/<cwd>/<uuid>/subagents/` tree on this machine (read-only). The row content
 *     is genuine; the Rust reader itself is not exercised (it needs the binary) — reported as such.
 *
 * Usage:  node e2e/state-shots-s829.mjs [--out <dir>] [--subagents <dir>] [--chrome <path>]
 * Exit 0 = every shot rendered without a pageerror or an ErrorBoundary crash.
 */
import { createServer } from "node:http";
import { readFile, readdir } from "node:fs/promises";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, extname, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import os from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const LAUNCHER = resolve(__dirname, "..");
const DIST = join(LAUNCHER, "dist");

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const OUT = resolve(arg("out", join(LAUNCHER, "screenshots", "s829-states")));
mkdirSync(OUT, { recursive: true });
/** `--only <fragment>` re-shoots one state without paying for the other eleven. */
const ONLY = arg("only", null);

if (!existsSync(join(DIST, "index.html"))) {
  console.error(`state-shots: no built bundle at ${DIST}. Run \`pnpm build\` first.`);
  process.exit(3);
}

// ---------- browser ----------
// playwright-core ships no browser; this machine has Chrome. An explicit path beats a download.
const { chromium } = createRequire(join(LAUNCHER, "package.json"))("playwright-core");
const CHROME =
  arg("chrome", null) ??
  process.env.LC_CHROME ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync(CHROME)) {
  console.error(`state-shots: no browser at ${CHROME}. Pass --chrome <path> or set LC_CHROME.`);
  process.exit(3);
}

// ---------- the real subagent tree on this machine (read-only) ----------
/** Pick the `subagents/` dir with the most transcripts, or take the one passed in. */
async function findSubagentsDir() {
  const explicit = arg("subagents", null);
  if (explicit) return explicit;
  const projects = join(os.homedir(), ".claude", "projects");
  if (!existsSync(projects)) return null;
  let best = null;
  for (const proj of await readdir(projects)) {
    const pdir = join(projects, proj);
    let sessions = [];
    try {
      sessions = await readdir(pdir);
    } catch {
      continue;
    }
    for (const s of sessions) {
      const sub = join(pdir, s, "subagents");
      if (!existsSync(sub)) continue;
      const files = (await readdir(sub)).filter((f) => f.endsWith(".jsonl"));
      if (!best || files.length > best.count) best = { dir: sub, count: files.length, parent: s };
    }
  }
  return best;
}

/** One JSONL line -> the `TranscriptBlock[]` shape `src/lib/tauri.ts` declares. */
function blocksOf(msg) {
  const content = msg?.content;
  if (typeof content === "string") {
    return [{ kind: "text", text: content, tool_use_id: null, tool_name: null, tool_input: null, tool_result_content: null, is_error: null }];
  }
  if (!Array.isArray(content)) return [];
  return content.map((b) => ({
    kind: b.type ?? "text",
    text: typeof b.text === "string" ? b.text : typeof b.thinking === "string" ? b.thinking : null,
    tool_use_id: b.id ?? b.tool_use_id ?? null,
    tool_name: b.name ?? null,
    tool_input: b.input ?? null,
    tool_result_content:
      typeof b.content === "string" ? b.content : b.content ? JSON.stringify(b.content).slice(0, 4000) : null,
    is_error: typeof b.is_error === "boolean" ? b.is_error : null,
  }));
}

/** Last renderable line of a transcript — what the strip's activity cell shows. */
function lastLineOf(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    for (const b of messages[i].blocks) {
      if (b.kind === "text" && b.text) return b.text.replace(/\s+/g, " ").trim().slice(0, 120);
      if (b.kind === "tool_use" && b.tool_name) return `${b.tool_name}(…)`;
    }
  }
  return null;
}

async function loadRealSubagents(found) {
  if (!found) return { entries: [], transcripts: {}, dir: null, parent: null };
  const dir = found.dir ?? found;
  const parent = found.parent ?? null;
  const files = (await readdir(dir)).filter((f) => f.endsWith(".jsonl")).sort();
  const entries = [];
  const transcripts = {};
  for (const f of files) {
    const agentId = f.replace(/^agent-/, "").replace(/\.jsonl$/, "");
    let meta = {};
    const metaPath = join(dir, f.replace(/\.jsonl$/, ".meta.json"));
    if (existsSync(metaPath)) {
      try {
        meta = JSON.parse(readFileSync(metaPath, "utf8"));
      } catch {
        /* a malformed sidecar is not a reason to drop the row — the fields stay null */
      }
    }
    const lines = readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean);
    const messages = [];
    let lastTs = null;
    for (const line of lines) {
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      if (rec.timestamp) lastTs = rec.timestamp;
      if (rec.type !== "user" && rec.type !== "assistant") continue;
      messages.push({
        role: rec.message?.role ?? rec.type,
        blocks: blocksOf(rec.message),
        timestamp: rec.timestamp ?? null,
        ...(rec.isMeta ? { is_meta: true } : {}),
      });
    }
    const tail = messages.slice(-200);
    entries.push({
      agent_id: agentId,
      tool_use_id: meta.toolUseId ?? null,
      agent_type: meta.agentType ?? null,
      description: meta.description ?? null,
      model: meta.model ?? null,
      spawn_depth: meta.spawnDepth ?? 1,
      last_activity_ms: lastTs ? Date.parse(lastTs) : null,
      has_transcript: messages.length > 0,
      last_line: lastLineOf(tail),
    });
    transcripts[agentId] = {
      agent_id: agentId,
      path: join(dir, f),
      messages: tail,
      agent_type: meta.agentType ?? null,
      description: meta.description ?? null,
      model: meta.model ?? null,
      last_activity_ms: lastTs ? Date.parse(lastTs) : null,
    };
  }
  return { entries, transcripts, dir, parent };
}

const found = await findSubagentsDir();
const real = await loadRealSubagents(found);
console.log(
  real.dir
    ? `subagents: ${real.entries.length} real transcripts from ${real.dir}`
    : "subagents: NONE found on this machine — strip/viewer shots will be skipped",
);

// ---------- static server for dist/ ----------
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
await new Promise((ok) => server.listen(14991, ok));
const BASE = "http://localhost:14991/";

// ---------- the Tauri mock (same seam scripts/render-audit.mjs uses) ----------
const MOCK = `
(() => {
  const agents = [
    { id: "alpha", label: "alpha", working_dir: "projects/alpha", locked: false, default_model: "opus-5", default_permission: "on", default_effort: "auto" },
    { id: "repo", label: "repo", working_dir: "projects/workspace", locked: false, default_model: "opus-5", default_permission: "on", default_effort: "auto" },
  ];
  let cbId = 0;
  const listeners = [];
  window.__mockListeners = listeners;
  window.__mockUnhandled = [];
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
    // T1751 items 4+5 (s832): a refusal is a STATE of this app and had no shot at all, which is
    // how a banner drawn over the transcript survived several passes. __mockSpawnError makes the
    // backend refuse exactly as it does in production - the string's prefix IS the contract
    // (BUSY:/IDLE:/OCCUPIED:/RUNNING:), so the shot exercises the real classifier.
    spawn_session: (args) => {
      if (window.__mockSpawnError) throw window.__mockSpawnError;
      return { session_id: window.__forceSessionId || ("mock-sess-" + (++sessionCounter)), agent_id: args.agentId, working_dir: "/mock/" + args.agentId, spawned_at: new Date().toISOString() };
    },
    write_session: () => null,
    write_session_protocol: () => null,
    pty_send_keys: () => null,
    close_session: () => null,
    list_resumable_sessions: () => [],
    search_sessions: () => [],
    read_prompts_library: () => [],
    list_worktrees: () => [],
    list_slash_commands: () => [],
    get_observability_log: () => [],
    list_observability_sessions: () => [],
    read_usage_log_recent: () => [],
    claude_account: () => ({ email: "operator@example.com", plan: "Max" }),
    repo_freshness: () => ({ status: "current", commits_behind: 0 }),
    build_freshness: () => ({ status: "current" }),
    get_runtime_diagnostics: () => ({ launcher_version: "0.1.1", platform: "macos", claude_binary_found: true, claude_binary_path: "/usr/local/bin/claude", cwd: "/mock", config_paths: [], agent_count: 2 }),
    read_agent_claude_md_info: () => null,
    // the states this run exists to photograph
    read_quota_state: () => window.__mockQuota ?? null,
    list_subagents: () => window.__realSubagents?.entries ?? [],
    subagent_transcript: (args) => {
      const t = window.__realSubagents?.transcripts?.[args.agentId];
      if (!t) return Promise.reject("SUBAGENT_TRANSCRIPT_NOT_FOUND: no transcript for " + args.agentId);
      return t;
    },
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
      if (invokeMap[cmd]) { try { return Promise.resolve(invokeMap[cmd](args)); } catch (e) { return Promise.reject(e); } }
      window.__mockUnhandled.push(cmd);
      return Promise.resolve(null);
    },
  };
})();
`;

// ---------- replayed Claude Code output ----------
// VERBATIM from a live 2.1.220 session (src/lib/__tests__/cc-statusline.test.ts) — not invented.
const CC_STATUSLINE = "ctx: 34% | 5h: 7% →0:52 | 7d: 48%/57%✓ | msg 2m | opus-5 @high";
// VERBATIM from `claude` 2.1.269's own compiled literal (see src/lib/cc-usage-limit.ts header).
const CC_LIMIT_BANNER = "Usage limit reached · continuing automatically at 8:49pm · esc to cancel";
const CC_LIMIT_STATUSLINE = "ctx: 71% | 5h: 98% →0:07 | 7d: 62%/57%⚠ | msg 1m | opus-5 @high";

/** A plausible screen: some scrollback, then the row CC keeps repainting at the bottom. */
const screen = (lines) => lines.map((l) => l + "\r\n").join("");

const PANE_SCREEN = screen([
  "[2J[H",
  "> przejrzyj stan repo",
  "",
  "⏺ Checking the working tree…",
  "",
  CC_STATUSLINE,
]);
const PANE_SCREEN_LIMIT = screen([
  "[2J[H",
  "> przejrzyj stan repo",
  "",
  CC_LIMIT_BANNER,
  "",
  CC_LIMIT_STATUSLINE,
]);

/** The parent-session conversation: one `Agent` dispatch per real subagent, so the strip has rows. */
function convoWithAgents(sid, entries) {
  const msgs = [
    { type: "system", subtype: "init", session_id: sid, model: "claude-opus-5", tools: ["Bash", "Read", "Agent"], mcp_servers: [], plugins: [] },
    { type: "assistant", message: { id: "msg_1", role: "assistant", model: "claude-opus-5", content: [{ type: "text", text: "Dispatching workers across four domains." }] } },
  ];
  const shown = entries.slice(0, 6);
  msgs.push({
    type: "assistant",
    message: {
      id: "msg_2",
      role: "assistant",
      model: "claude-opus-5",
      content: shown.map((e) => ({
        type: "tool_use",
        id: e.tool_use_id ?? `tu_${e.agent_id}`,
        name: "Agent",
        input: { subagent_type: e.agent_type ?? "general-purpose", description: e.description ?? e.agent_id, prompt: "…" },
      })),
      usage: { input_tokens: 4200, output_tokens: 180, cache_read_input_tokens: 88000 },
    },
  });
  return msgs;
}

const QUOTA = {
  absent: null, // `quota.rs` returns null when there is no file at all — the "this Mac" case
  stale: { five_hour_pct: 5.0, five_hour_reset_in: null, seven_day_actual_pct: 11.0, seven_day_expected_pct: 40.0, freshness: "stale", age_seconds: 13_000_000, last_updated: "2026-04-15T14:18:42" },
  fresh: { five_hour_pct: 23.0, five_hour_reset_in: "2:41", seven_day_actual_pct: 48.0, seven_day_expected_pct: 57.0, freshness: "fresh", age_seconds: 240, last_updated: "2026-09-12T19:30:00" },
};

// ---------- shot machinery ----------
const browser = await chromium.launch({ executablePath: CHROME });
const log = [];

async function shot(name, { width = 1440, height = 900, theme = "dark", url = BASE, drive, extraInit = "", clip = null } = {}) {
  if (ONLY && !name.includes(ONLY)) return;
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme === "dark" ? "dark" : "light", deviceScaleFactor: 2 });
  await ctx.addInitScript(MOCK);
  await ctx.addInitScript(`
    window.__realSubagents = ${JSON.stringify({ entries: real.entries, transcripts: real.transcripts })};
    window.localStorage.setItem("theme", ${JSON.stringify(theme)});
    window.localStorage.setItem("cl-onboarding-dismissed-v1", "true");
    ${extraInit}
  `);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForTimeout(700);
  await page.evaluate((t) => {
    if (t === "dark") document.documentElement.classList.add("dark");
    else document.documentElement.classList.remove("dark");
  }, theme);
  let note = "";
  if (drive) note = (await drive(page)) ?? "";
  await page.waitForTimeout(400);
  const target = clip ? await page.locator(clip).first() : null;
  if (target && (await target.count()) > 0) {
    await target.screenshot({ path: join(OUT, name + ".png") }).catch(async () => {
      await page.screenshot({ path: join(OUT, name + ".png") });
    });
  } else {
    await page.screenshot({ path: join(OUT, name + ".png") });
  }
  const crashed = await page.locator("h1", { hasText: "Render error" }).count().then((n) => n > 0).catch(() => false);
  const unhandled = await page.evaluate(() => [...new Set(window.__mockUnhandled ?? [])]);
  await ctx.close();
  // A shot that renders cleanly can still photograph a broken state (D1: the boundary rendered
  // perfectly at the wrong place). A drive() may therefore return a MEASURED verdict: the literal
  // `ASSERT-FAIL` anywhere in its note fails the shot, so a measurable defect exits non-zero
  // instead of waiting for someone to look at the PNG.
  const asserted = note.includes("ASSERT-FAIL");
  const ok = errors.length === 0 && !crashed && !asserted;
  log.push({ name, ok, errors, crashed, unhandled, note });
  console.log(
    (ok ? "✓" : "✗") + " " + name,
    crashed ? "ERRORBOUNDARY-CRASH" : "",
    asserted ? "MEASURED-ASSERTION-FAILED" : "",
    errors.length ? "PAGEERRORS:" + errors.length + " " + errors[0].slice(0, 120) : "",
    unhandled.length ? "unhandled:" + unhandled.join(",") : "",
    note ? "| " + note : "",
  );
}

/** Click an agent into a pane. The EmptyState quick-spawn card is the second occurrence. */
async function spawnAgent(page, name = "alpha") {
  const n = await page.getByText(name, { exact: true }).count();
  await page.getByText(name, { exact: true }).nth(n > 1 ? 1 : 0).click({ force: true });
  await page.waitForTimeout(600);
}

/** Feed a PTY data chunk on the session's own stream — the real ingest path. */
async function feedPty(page, sid, chunk) {
  return page.evaluate(([s, c]) => window.__mockEmit(`session:${s}`, { type: "data", chunk: c }), [sid, chunk]);
}

async function feedStream(page, sid, events) {
  for (const ev of events) {
    await page.evaluate(([s, line]) => window.__mockEmit("claude-stream:" + s, { type: "stdout", line }), [sid, JSON.stringify(ev)]);
    await page.waitForTimeout(90);
  }
}

const SID = "mock-sess-1";
const forceSid = `window.__forceSessionId = ${JSON.stringify(SID)};`;

/** Bring a pane up and paint Claude Code's statusline into its hidden terminal. */
const panePaneWith = (screenChunk, extraEvents = []) => async (page) => {
  await spawnAgent(page);
  if (extraEvents.length) await feedStream(page, SID, extraEvents);
  const delivered = await feedPty(page, SID, screenChunk);
  // PtyLiveStatus polls the buffer at 100ms and publishes on change; give it several ticks.
  await page.waitForTimeout(1500);
  const chip = await page.locator(".field.f-5h").first().innerText().catch(() => "(no .f-5h in DOM)");
  return `pty-listeners=${delivered} chip="${chip.replace(/\s+/g, " ").trim()}"`;
};

// (a) the 5h usage chip — fresh, then the limit state
await shot("a1-usage-chip-fresh-dark", { extraInit: forceSid, drive: panePaneWith(PANE_SCREEN) });
await shot("a2-usage-chip-limit-dark", { extraInit: forceSid, drive: panePaneWith(PANE_SCREEN_LIMIT) });
await shot("g1-usage-chip-fresh-light", { theme: "light", extraInit: forceSid, drive: panePaneWith(PANE_SCREEN) });
await shot("g2-usage-chip-limit-narrow", { width: 820, height: 720, extraInit: forceSid, drive: panePaneWith(PANE_SCREEN_LIMIT) });

// (b) the AppBar quota widget in each honesty state
for (const [state, value] of Object.entries(QUOTA)) {
  await shot(`b-quota-${state}-dark`, {
    extraInit: `window.__mockQuota = ${JSON.stringify(value)};`,
    drive: async (page) => {
      await page.waitForTimeout(900);
      const bar = await page.locator("header, .appbar, [data-testid='app-bar']").first().innerText().catch(() => "(no app bar matched)");
      return `appbar="${bar.replace(/\s+/g, " ").trim().slice(0, 140)}"`;
    },
  });
}

// (c) the subagent strip with real rows · (d) the viewer in-pane · (f) a dragged boundary
const withStrip = async (page) => {
  await spawnAgent(page);
  await feedStream(page, SID, convoWithAgents(SID, real.entries));
  await page.waitForTimeout(1200);
  const strip = page.locator("[data-testid='subagent-strip']");
  const n = await strip.count();
  const rows = n ? (await strip.first().innerText()).replace(/\s+/g, " ").trim().slice(0, 160) : "";
  return `strip=${n} rows="${rows}"`;
};
await shot("c-subagent-strip-rows-dark", { extraInit: forceSid, drive: withStrip });

/**
 * Enter ONE NAMED row's viewer.
 *
 * The first version of this clicked strip buttons by INDEX until a viewer appeared, and the narrow
 * shot it produced (`g3`) came out with an empty body and a nameless breadcrumb — which read exactly
 * like a responsive defect and was very nearly filed as one. It was the click: the row order and the
 * button count are not the same at every width. A shot whose subject depends on button geometry
 * cannot be evidence about the subject, so the row is chosen by its own description text.
 */
async function enterRowNamed(page, description) {
  const clicked = await page.evaluate((desc) => {
    const strip = document.querySelector("[data-testid='subagent-strip']");
    if (!strip) return "no strip";
    for (const b of strip.querySelectorAll("button")) {
      if ((b.textContent || "").trim() !== "enter") continue;
      let n = b.parentElement;
      for (let up = 0; up < 5 && n; up++, n = n.parentElement) {
        if ((n.textContent || "").includes(desc)) {
          b.click();
          return "clicked";
        }
      }
    }
    return "no row matched " + desc;
  }, description);
  await page.waitForTimeout(1600);
  return clicked;
}

/** The row every viewer shot enters — named, so the shot's subject does not depend on geometry. */
const ROW = real.entries.find((e) => e.has_transcript && e.description) ?? real.entries[0];

const viewerDrive = async (page) => {
  const s = await withStrip(page);
  const how = await enterRowNamed(page, ROW.description);
  const v = await page.locator("[data-testid='subagent-viewer']").count();
  const crumb = v
    ? (await page.locator("[data-testid='subagent-breadcrumb']").first().innerText().catch(() => "")).replace(/\s+/g, " ").trim()
    : "";
  const msgs = await page.evaluate(() => {
    const b = document.querySelector("[data-testid='subagent-conversation']");
    return b ? b.querySelectorAll("[data-index], article, li, [class*='row']").length : -1;
  });
  const pending = await page.locator("[data-testid='subagent-pending']").count();
  // D8 — `innerText` returns the subagent's name even when it is rendered at ZERO width, which is
  // how the original pass missed it. The RECT is the measurement that cannot be fooled.
  const nameW = await page.evaluate(() => {
    const crumb = document.querySelector("[data-testid='subagent-breadcrumb']");
    if (!crumb) return -1;
    const el =
      crumb.querySelector("[data-testid='subagent-breadcrumb-title']") ??
      [...crumb.children].find((c) => c.tagName === "SPAN" && getComputedStyle(c).flexGrow !== "0");
    return el ? Math.round(el.getBoundingClientRect().width) : -1;
  });
  return `${s} enter=${how} viewer=${v} msgs=${msgs} pending=${pending} nameW=${nameW}px breadcrumb="${crumb}"`;
};

await shot("d-subagent-viewer-inpane-dark", { extraInit: forceSid, drive: viewerDrive });
await shot("g3-subagent-viewer-inpane-narrow-light", {
  width: 820,
  height: 720,
  theme: "light",
  extraInit: forceSid,
  drive: viewerDrive,
});

// (e) the same subagent in its own window — App.tsx's `?subagent=&parent=` route, which is exactly
//     what `openSubagentWindow` loads into the detached WebviewWindow. The OS window itself is
//     Tauri-only and is NOT what this shot proves; the route's rendering is.
if (real.entries.length) {
  const first = real.entries.find((e) => e.has_transcript) ?? real.entries[0];
  await shot("e-subagent-own-window-route-dark", {
    width: 960,
    height: 640,
    url: `${BASE}?subagent=${encodeURIComponent(first.agent_id)}&parent=${encodeURIComponent(real.parent ?? "parent")}`,
    drive: async (page) => {
      await page.waitForTimeout(1400);
      const v = await page.locator("[data-testid='subagent-viewer']").count();
      const conv = await page.locator("[data-testid='subagent-conversation']").count();
      return `agent=${first.agent_id} viewer=${v} conversation=${conv}`;
    },
  });
}

// (f) a dragged pane boundary — two panes, then drag the splitter by `dx` px.
//
// The FIRST version of this shot only reported where the handle ended up, and a reader had to spot
// that -260 px of mouse had moved it -438 px. The measurement is the whole point of the state, so
// it is now an assertion: a drag must move the boundary by what the pointer moved (±TOL px), and a
// shot that photographs anything else fails the run.
const DRAG_TOL_PX = 10;

async function dragBoundaryBy(page, dx) {
  await spawnAgent(page, "alpha");
  await spawnAgent(page, "repo");
  await page.waitForTimeout(800);
  const sep = page.locator("[role='separator'], [data-panel-resize-handle-id]");
  const n = await sep.count();
  if (!n) return { note: "NO SPLITTER FOUND — ASSERT-FAIL" };
  const box = await sep.first().boundingBox();
  if (!box) return { note: `splitters=${n} but no bounding box — ASSERT-FAIL` };
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx, cy, { steps: 20 });
  await page.mouse.up();
  await page.waitForTimeout(700);
  const after = await sep.first().boundingBox();
  const stored = await page.evaluate(() => {
    const hits = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (/pane|size|split/i.test(k)) hits.push(`${k}=${localStorage.getItem(k).slice(0, 60)}`);
    }
    return hits.join(" ; ");
  });
  const moved = after ? after.x - box.x : NaN;
  return {
    moved,
    note:
      `splitters=${n} mouse=${dx}px handle=${Number.isFinite(moved) ? Math.round(moved) : "?"}px ` +
      `persisted[${stored || "none"}]`,
  };
}

await shot("f-pane-boundary-dragged-dark", {
  drive: async (page) => (await dragBoundaryBy(page, -260)).note,
});

// (f2) the same gesture, now asserted — the acceptance shot for the D1 fix (s829 worker R).
await shot("f2-pane-boundary-dragged-fixed-dark", {
  drive: async (page) => {
    const dx = -260;
    const { moved, note } = await dragBoundaryBy(page, dx);
    const off = Math.abs((moved ?? NaN) - dx);
    const verdict = off <= DRAG_TOL_PX ? `ASSERT-OK off=${Math.round(off)}px` : `ASSERT-FAIL off=${Math.round(off)}px`;
    return `${note} ${verdict} (tolerance ${DRAG_TOL_PX}px)`;
  },
});

// (h) a SQUEEZED pane — the D2 state. Reached without a drag, by persisting the extreme split the
// store would have stored, so the shot is about the narrow pane and not about the drag.
//
// The measurement is the verdict: `scrollWidth > clientWidth` on the statusline or the composer
// means the row is WIDER than its pane and is being cut by `overflow:hidden` — the defect. A row
// that has collapsed or ellipsised instead fits, whatever it had to drop to get there.
await shot("h-narrow-pane-chrome-dark", {
  extraInit: `window.localStorage.setItem("lc-pane-sizes", ${JSON.stringify(
    JSON.stringify({ 2: { cols: [12, 88], rows: [100] } }),
  )});`,
  drive: async (page) => {
    await spawnAgent(page, "alpha");
    await spawnAgent(page, "repo");
    await page.waitForTimeout(900);
    const m = await page.evaluate(() => {
      const pane = document.querySelector(".lc-pane");
      const q = (sel) => {
        const el = pane?.querySelector(sel);
        if (!el) return { sel, missing: true };
        return { sel, clientW: el.clientWidth, scrollW: el.scrollWidth, over: el.scrollWidth - el.clientWidth };
      };
      const kids = [...(pane?.querySelectorAll(".lc-pane-status .right > *") ?? [])]
        .filter((el) => el.getBoundingClientRect().width > 0)
        .map((el) => `${el.className.replace(/\s+/g, ".")}:${Math.round(el.getBoundingClientRect().width)}`);
      // The composer hint is EXPECTED to overflow its box — that is what an ellipsis is. What the
      // shot records is that it is being ellipsised rather than sliced by the pane edge.
      const hint = pane?.querySelector(".lc-input-hint");
      return {
        paneW: pane ? Math.round(pane.getBoundingClientRect().width) : -1,
        hint: hint
          ? `${hint.clientWidth}/${hint.scrollWidth} ${getComputedStyle(hint).textOverflow}`
          : "absent",
        kids,
        rows: [q(".lc-pane-status"), q(".lc-pane-status .left"), q(".lc-pane-status .right"), q(".lc-input-line")],
      };
    });
    const clipped = m.rows.filter((r) => !r.missing && r.over > 1);
    return (
      `pane=${m.paneW}px seats[${m.kids.join(" ")}] hint[${m.hint}] ` +
      m.rows.map((r) => (r.missing ? `${r.sel}=absent` : `${r.sel} ${r.clientW}/${r.scrollW}`)).join(" ") +
      (clipped.length ? ` ASSERT-FAIL clipped:${clipped.map((c) => c.sel).join(",")}` : " ASSERT-OK nothing-clipped")
    );
  },
});

// ---------------------------------------------------------------------------
// T1751 item 8 (s832) - the right gutter must live INSIDE the pane.
//
// The defect (user, Image #43): T1746 item 1 moved the hover gutter (timestamp + copy chip + Txt)
// out of the message box to `left: 100%`, which put it PAST the pane's width - so a full-width
// assistant message made the whole transcript scrollable sideways. jsdom cannot see this: it has no
// layout engine, so `scrollWidth` there is always 0. Only a real engine can answer, which is why
// the assertion lives in this driver and is repeated at both widths the card names.
// ---------------------------------------------------------------------------
const LONG_REPLY =
  "The reserved-gutter check needs a message that actually fills the pane, so this paragraph is " +
  "deliberately long and unbroken by markdown: it wraps to several lines at 1440px and to many " +
  "more at 720px, which is exactly the state in which the hover gutter used to be pushed past " +
  "the right edge of the transcript and turn the pane into a horizontally scrollable surface.";

async function measureOverflow(page) {
  await spawnAgent(page);
  await feedStream(page, SID, [
    { type: "system", subtype: "init", session_id: SID, model: "claude-opus-5", tools: ["Bash"], mcp_servers: [], plugins: [] },
    {
      type: "assistant",
      message: { id: "msg_gutter", role: "assistant", model: "claude-opus-5", content: [{ type: "text", text: LONG_REPLY }] },
    },
  ]);
  await page.waitForTimeout(700);
  // Hover the message: the gutter is opacity-0 until then, and an invisible box still takes width.
  await page.locator(".lc-assistant-msg").first().hover().catch(() => {});
  await page.waitForTimeout(200);
  return page.evaluate(() => {
    const view = document.querySelector(".lc-stream-view");
    const msg = document.querySelector(".lc-assistant-msg");
    if (!view) return { missing: true };
    const gutter = document.querySelector(".lc-copy-md-btn");
    const viewRight = view.getBoundingClientRect().right;
    const gutterRight = gutter ? gutter.getBoundingClientRect().right : null;
    return {
      clientW: view.clientWidth,
      scrollW: view.scrollWidth,
      msgW: msg ? Math.round(msg.getBoundingClientRect().width) : -1,
      gutterOverhang: gutterRight === null ? null : Math.round(gutterRight - viewRight),
    };
  });
}

function overflowVerdict(m) {
  if (m.missing) return "ASSERT-FAIL no .lc-stream-view in the DOM";
  const over = m.scrollW - m.clientW;
  const gutterOut = m.gutterOverhang !== null && m.gutterOverhang > 1;
  const verdict = over > 1 || gutterOut ? "ASSERT-FAIL" : "ASSERT-OK";
  return `transcript ${m.clientW}/${m.scrollW} (over=${over}) msg=${m.msgW} gutterOverhang=${m.gutterOverhang} ${verdict}`;
}

await shot("i-gutter-no-horizontal-scroll-1440-dark", {
  width: 1440,
  extraInit: forceSid,
  drive: async (page) => overflowVerdict(await measureOverflow(page)),
});

await shot("i-gutter-no-horizontal-scroll-720-dark", {
  width: 720,
  extraInit: forceSid,
  drive: async (page) => overflowVerdict(await measureOverflow(page)),
});

// ---------------------------------------------------------------------------
// T1751 items 4 + 5 (s832) - what a refused spawn looks like.
//
// item 4: the banner used to be `position: absolute` inside the transcript scroller, covering the
//         conversation while the operator scrolled. It must now sit in its own row above the
//         composer, and the shot MEASURES that: the banner's box may not overlap the transcript's.
// item 5: the sidebar may not call an occupancy refusal `error` in red - `busy elsewhere`, quiet.
// ---------------------------------------------------------------------------
const BUSY_REFUSAL =
  'BUSY: session "alpha-01" is working in another window (interactive/cli, pid 5679) - busy for ' +
  "2min. Answer it there, or wait until the turn ends. Two processes writing one transcript " +
  "mid-turn overwrite each other's work, so there is no override here.";

async function refusalState(page) {
  await spawnAgent(page);
  await page.waitForTimeout(800);
  return page.evaluate(() => {
    const banner = document.querySelector("[data-testid='refusal-banner']");
    const view = document.querySelector(".lc-stream-view");
    const status = document.querySelector(".lc-agent-row .status");
    if (!banner) return { missing: "refusal-banner" };
    const b = banner.getBoundingClientRect();
    const v = view ? view.getBoundingClientRect() : null;
    return {
      position: getComputedStyle(banner).position,
      headline: banner.textContent.slice(0, 60),
      overlapsTranscript: v ? b.top < v.bottom - 1 && b.bottom > v.top + 1 : null,
      sidebar: status ? `${status.textContent}|${status.className}` : "no status text",
    };
  });
}

await shot("j-refusal-busy-inflow-dark", {
  extraInit: `${forceSid} window.__mockSpawnError = ${JSON.stringify(BUSY_REFUSAL)};`,
  drive: async (page) => {
    const m = await refusalState(page);
    if (m.missing) return `ASSERT-FAIL no ${m.missing} in the DOM`;
    const overlayed = m.position === "absolute" || m.position === "fixed" || m.overlapsTranscript === true;
    const redSidebar = /is-error/.test(m.sidebar);
    const saysBusy = /busy elsewhere/i.test(m.sidebar);
    return (
      `banner position=${m.position} overlapsTranscript=${m.overlapsTranscript} ` +
      `sidebar="${m.sidebar}" ` +
      (overlayed ? "ASSERT-FAIL banner-over-transcript " : "") +
      (redSidebar ? "ASSERT-FAIL sidebar-red-on-a-refusal " : "") +
      (saysBusy ? "" : "ASSERT-FAIL sidebar-does-not-say-busy-elsewhere ") +
      (!overlayed && !redSidebar && saysBusy ? "ASSERT-OK" : "")
    );
  },
});

await shot("j2-refusal-crash-still-red-dark", {
  extraInit: `${forceSid} window.__mockSpawnError = "spawn failed: claude not found on PATH";`,
  drive: async (page) => {
    const m = await refusalState(page);
    if (m.missing) return `ASSERT-FAIL no ${m.missing} in the DOM`;
    // The other half of item 5: a REAL failure must keep the red `error`, or the fix would have
    // traded one wrong colour for another.
    const red = /is-error/.test(m.sidebar);
    return `sidebar="${m.sidebar}" banner="${m.headline}" ${red ? "ASSERT-OK" : "ASSERT-FAIL real-failure-not-marked-error"}`;
  },
});

await browser.close();
server.close();

const failed = log.filter((l) => !l.ok);
console.log(`\n${log.length} shots -> ${OUT}`);
console.log(failed.length === 0 ? "ALL SHOTS RENDERED CLEAN" : `${failed.length} SHOT(S) WITH ERRORS: ${failed.map((f) => f.name).join(", ")}`);
process.exit(failed.length === 0 ? 0 : 1);
