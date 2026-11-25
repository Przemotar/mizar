#!/usr/bin/env node
/**
 * record-demo.mjs - the README demo (B291 (1)): a calm, real-speed recording of the real app drawn
 * from the render gate's mock backend, turned into a palette-optimised GIF and an mp4.
 *
 *   npx vite build                      # once, the gate draws dist/
 *   node scripts/demo/record-demo.mjs   # -> docs/launch/demo/mizar-demo.{gif,mp4}
 *
 * Environment: GATE_PORT (the static server's port, default 14990), DEMO_OUT (output folder),
 * DEMO_KEEP_FRAMES=1 (keep the raw frames folder and print where it is), LC_CHROME (the browser).
 * Needs ffmpeg on PATH.
 *
 * One scripted scene, nothing sped up or zoomed, no captions over the UI (the launch research of
 * 2026-11-02: frantic, zooming demos were criticised). Mock projects only - alpha, beta, gamma -
 * and mock paths (/mock/...), never a real screen (CLAUDE.md rule 2). The beats:
 *   1. three sessions side by side, each working - tool rows land;
 *   2. beta finishes while you are in alpha: its pane warms, its session row says "your turn";
 *   3. a click on beta's session row takes you there (a soft ring shows what gets clicked); a
 *      scroll reads it, and the row turns to its prompt cache: "Ns · warm";
 *   4. alpha asks for a permission: Claude Code's prompt becomes a card; a click answers it;
 *   5. the calm grid: two finished and read, gamma still testing.
 *
 * The Ctrl/Cmd+J jump and the top bar's "Waiting for you" chip were retired in B155 (A4): the
 * panes and the session rows say who waits, so the demo shows those.
 *
 * Frames come from the DevTools screencast (PNG, one per painted frame, with its timestamp), so
 * the video keeps the real timing; ffmpeg joins them at a constant rate.
 */
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { LAUNCHER } from "../gate/env.mjs";
import { browser } from "../gate/browser.mjs";
import { server, URL_ } from "../gate/server.mjs";
import { MOCK } from "../gate/mock-ipc.mjs";
import { IDLE_PROBE, trackRequests, settle, spawnAgent } from "../gate/harness.mjs";

const OUT = resolve(process.env.DEMO_OUT ?? join(LAUNCHER, "docs", "launch", "demo"));
const KEEP = process.env.DEMO_KEEP_FRAMES === "1";
const W = 1280;
const H = 760;
const FPS = 15; // the GIF's rate; the mp4 keeps 30

mkdirSync(OUT, { recursive: true });
const FRAMES = mkdtempSync(join(tmpdir(), "mizar-demo-"));

// ---------- the mock world: three projects, nothing else ----------
const PROJECTS = `window.__mockAgents = ["alpha", "beta", "gamma"].map((id) => ({
  id, label: id, working_dir: "/mock/projects/" + id, locked: false,
  default_model: "opus-4-8", default_permission: "on", default_effort: "auto",
}));
window.__mockGitStatus = { branch: "main", modified: 0, added: 0, is_worktree: false };
// B590 (owner 2026-11-20: "why doesn't the left panel show usage, recent sessions?"): the sidebar's
// usage bar and Recent list as on a working machine - mock numbers and mock titles only.
window.__mockUsageQuota = { available: true, reason: null, five_hour_pct: 34, five_hour_resets_at: new Date(Date.now() + 118 * 60000).toISOString(), seven_day_pct: 18, seven_day_resets_at: new Date(Date.now() + 101 * 3600000).toISOString(), age_seconds: 20, stale: false };
window.__mockResumables = [
  { uuid: "0c1f4b2a-4444-4c1d-9e0a-dddddddddddd", cwd: "/mock/projects/alpha", mtime: Math.floor(Date.now() / 1000) - 2400, preview: "Add keyboard shortcuts to the toolbar", ai_title: "Toolbar shortcuts", message_count: 31 },
  { uuid: "0c1f4b2a-5555-4c1d-9e0a-eeeeeeeeeeee", cwd: "/mock/projects/gamma", mtime: Math.floor(Date.now() / 1000) - 10800, preview: "Write the release notes for 2.4", ai_title: "Release notes 2.4", message_count: 12 },
  { uuid: "0c1f4b2a-6666-4c1d-9e0a-ffffffffffff", cwd: "/mock/projects/beta", mtime: Math.floor(Date.now() / 1000) - 86400, preview: "Why is the CI cache missing on main?", ai_title: "CI cache miss", message_count: 18 },
];`;
// the gate's spawn answers a Windows-style C:/mock/<id>; the demo is a Mac, so the folder reads /mock/projects/<id>
const MAC_PATHS = `if (window.top === window) {
  const inv = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = (cmd, args = {}) => {
    const r = inv(cmd, args);
    return cmd === "spawn_session" ? r.then((s) => ({ ...s, working_dir: "/mock/projects/" + args.agentId })) : r;
  };
}`;

const MODEL = "claude-opus-5-5";
// a 1 h cache write, so the cache warmth reads against Claude Code's own hour
const usage = (read, out = 120) => ({ input_tokens: 6, output_tokens: out, cache_read_input_tokens: read, cache_creation_input_tokens: 2400, cache_creation: { ephemeral_1h_input_tokens: 2400, ephemeral_5m_input_tokens: 0 } });
const init = (s) => ({ type: "system", subtype: "init", session_id: s, model: MODEL, tools: ["Bash", "Read", "Edit", "Grep"], mcp_servers: [], plugins: [] });
const human = (text) => ({ type: "user", origin: { kind: "human" }, message: { role: "user", content: [{ type: "text", text }] } });
let n = 0;
const say = (text, read) => ({ type: "assistant", message: { id: `d${++n}`, role: "assistant", model: MODEL, content: [{ type: "text", text }], usage: usage(read) } });
const tool = (id, name, input, text = null, read = 40000) => ({
  type: "assistant",
  message: { id: `d${++n}`, role: "assistant", model: MODEL, content: [...(text ? [{ type: "text", text }] : []), { type: "tool_use", id, name, input }], usage: usage(read, 60) },
});
const result = (id, content) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });
const done = (s, ms, read) => ({ type: "result", subtype: "success", result: "done", total_cost_usd: 0, duration_ms: ms, session_id: s, usage: usage(read, 900) });

// spawn order = grid order: alpha the tall pane on the left, beta top right, gamma bottom right
const A = "mock-sess-1";
const B = "mock-sess-2";
const G = "mock-sess-3";

const ALPHA_ASK = "Add a dark-mode toggle to the settings page";
const BETA_ASK = "Rename loadConfig to readSettings and update every caller";
const GAMMA_ASK = "Run the test suite and fix what fails";

// Before the recording starts: his message (sent from the pane, echoed by the session) and a first step.
const alphaOpen = [init(A), human(ALPHA_ASK), tool("a1", "Read", { file_path: "/mock/projects/alpha/src/settings/SettingsPage.tsx" }, "Reading the settings page first.", 27000), result("a1", "export function SettingsPage() {\n  // 212 lines\n}")];
const betaOpen = [init(B), human(BETA_ASK), tool("b1", "Grep", { pattern: "loadConfig", path: "src" }, "Finding every caller first.", 31000), result("b1", "src/config/load.ts\nsrc/app/boot.ts")];
const gammaOpen = [init(G), human(GAMMA_ASK), tool("g1", "Bash", { command: "pnpm test", description: "Run the test suite" }, "Running the suite first, then I will look at each failure.", 52000)];

// ---------- Claude Code's permission prompt, as its terminal draws it (2.1.303's layout) ----------
const RULE = "╌".repeat(80);
const PERMISSION_SCREEN = [
  "",
  " ▐▛███▜▌   Claude Code v2.1.303",
  "▝▜█████▛▘  Opus 5.5 · Claude Max",
  "  ▘▘ ▝▝    /mock/projects/alpha",
  "",
  `❯ ${ALPHA_ASK}`,
  "",
  "● Checking the theme tests before the change",
  "  ⎿  $ pnpm vitest run src/settings",
  "",
  "─".repeat(100),
  " Bash command",
  " Run the settings tests",
  RULE,
  " pnpm vitest run src/settings",
  RULE,
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. Yes, and don't ask again for pnpm vitest commands in /mock/projects/alpha",
  "   3. No",
  "",
  " Esc to cancel",
].join("\r\n");
// after the answer: the prompt is gone and the command runs
const RUNNING_SCREEN = ["", `❯ ${ALPHA_ASK}`, "", "● Checking the theme tests before the change", "  ⎿  Running…", ""].join("\r\n");

// ---------- driving ----------
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const emitOne = (p, s, ev) => p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [s, JSON.stringify(ev)]);
const emitAll = async (p, s, evs) => { for (const ev of evs) await emitOne(p, s, ev); };
const screen = (p, s, text) => p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [s, "\x1b[2J\x1b[H" + text]);
const pane = (p, i) => p.locator(".lc-grid > .lc-pane").nth(i);
/** His message, sent from the pane's own input box (so the pane reads "working" as in real use). */
const send = async (p, i, text) => {
  const box = pane(p, i).locator("[data-testid='composer']").first();
  await box.click({ force: true });
  await box.fill(text);
  await p.keyboard.press("Enter");
  await settle(p, 300);
};
/** The pointer rests in the sidebar's empty space, so no hover affordance shows in a pane. */
const restMouse = (p) => p.mouse.move(130, H - 160);
/** A scroll in a pane = he reads it (B241: a scroll, press or key picks a wait up). */
const read = async (p, i) => {
  const b = await pane(p, i).locator("[data-testid='transcript']").first().boundingBox();
  await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await p.mouse.wheel(0, -90);
  await wait(450);
  await p.mouse.wheel(0, 90);
  await wait(250);
  await restMouse(p);
};

/** A soft ring around what is about to be clicked: it fades in, holds, and fades out after the click. */
const RING_CSS = `
.demo-ring { position: fixed; pointer-events: none; z-index: 2147483647; border-radius: 8px;
  box-shadow: 0 0 0 2px rgba(255,255,255,.55), 0 0 18px 2px rgba(255,255,255,.18);
  opacity: 0; transition: opacity 260ms ease; }
.demo-ring.on { opacity: 1; }`;
async function ringClick(page, locator, { lead = 900, after = 350, pad = 3 } = {}) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("demo: the click target is not on screen");
  await page.evaluate(([b, pd, css]) => {
    if (!document.getElementById("demo-ring-css")) {
      const s = document.createElement("style");
      s.id = "demo-ring-css";
      s.textContent = css;
      document.head.appendChild(s);
    }
    const r = document.createElement("div");
    r.className = "demo-ring";
    r.id = "demo-ring";
    Object.assign(r.style, { left: `${b.x - pd}px`, top: `${b.y - pd}px`, width: `${b.width + 2 * pd}px`, height: `${b.height + 2 * pd}px` });
    document.body.appendChild(r);
    requestAnimationFrame(() => requestAnimationFrame(() => r.classList.add("on")));
  }, [box, pad, RING_CSS]);
  await wait(lead);
  await locator.click({ force: true });
  await wait(after);
  await page.evaluate(() => {
    const r = document.getElementById("demo-ring");
    if (!r) return;
    r.classList.remove("on");
    setTimeout(() => r.remove(), 400);
  });
}

// ---------- the recording ----------
const frames = []; // { file, t }
let t0 = null;
let tEnd = null;
const marks = [];
const mark = (what) => {
  const t = (Date.now() - t0) / 1000;
  marks.push([t, what]);
  console.log(`  ${t.toFixed(1).padStart(5)} s  ${what}`);
};

let failed = null;
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, colorScheme: "dark" });
try {
  await ctx.addInitScript(IDLE_PROBE);
  await ctx.addInitScript(MOCK);
  await ctx.addInitScript(MAC_PATHS);
  await ctx.addInitScript(`if (window.top === window) {
    window.localStorage.setItem("theme", "dark");
    window.localStorage.setItem("claude-launcher:action-groups", "open");
    Object.defineProperty(navigator, "platform", { get: () => "MacIntel", configurable: true });
    ${PROJECTS}
  }`);
  const page = await ctx.newPage();
  trackRequests(page);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(URL_, { waitUntil: "load" });
  await settle(page, 800);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await settle(page, 350);

  // set the stage (not recorded): three panes, each with his message and a first step
  await spawnAgent(page, "alpha");
  await spawnAgent(page, "beta");
  await spawnAgent(page, "gamma");
  const panes = await page.locator(".lc-grid > .lc-pane").count();
  if (panes !== 3) throw new Error(`demo: ${panes} panes on screen, want 3`);
  await send(page, 0, ALPHA_ASK);
  await emitAll(page, A, alphaOpen);
  await send(page, 1, BETA_ASK);
  await emitAll(page, B, betaOpen);
  await send(page, 2, GAMMA_ASK);
  await emitAll(page, G, gammaOpen);
  // he is in alpha's pane
  await pane(page, 0).locator("[data-testid='transcript']").first().click({ position: { x: 40, y: 40 }, force: true });
  await restMouse(page);
  await settle(page, 1500);

  // ---------- start the screencast ----------
  const cdp = await ctx.newCDPSession(page);
  cdp.on("Page.screencastFrame", async ({ data, metadata, sessionId }) => {
    const file = join(FRAMES, `f${String(frames.length).padStart(5, "0")}.png`);
    writeFileSync(file, Buffer.from(data, "base64"));
    frames.push({ file, t: metadata.timestamp });
    await cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "png", maxWidth: W, maxHeight: H, everyNthFrame: 1 });
  t0 = Date.now();
  mark("1. three sessions working");

  // beat 1: tool rows land in all three, about one a second
  await wait(1000);
  await emitAll(page, B, [tool("b2", "Read", { file_path: "/mock/projects/beta/src/config/load.ts" }, null, 33000), result("b2", "export function loadConfig(path: string) {\n  // 48 lines\n}")]);
  await wait(800);
  await emitAll(page, A, [tool("a2", "Grep", { pattern: "theme", path: "src/settings" }, null, 29000), result("a2", "src/settings/SettingsPage.tsx\nsrc/settings/theme.ts")]);
  await wait(800);
  await emitAll(page, B, [tool("b3", "Edit", { file_path: "/mock/projects/beta/src/config/load.ts", old_string: "export function loadConfig(path: string) {", new_string: "export function readSettings(path: string) {" }, null, 35000), result("b3", "The file has been updated.")]);
  await wait(800);
  await emitAll(page, G, [result("g1", " ✓ 212 passed\n ✗ 2 failed: src/date/format.test.ts"), tool("g2", "Read", { file_path: "/mock/projects/gamma/src/date/format.ts" }, "Two failures, both in the date formatter.", 54000), result("g2", "export function formatDate(d: Date) {\n  // 30 lines\n}")]);
  await wait(800);
  await emitAll(page, B, [tool("b4", "Edit", { file_path: "/mock/projects/beta/src/app/boot.ts", old_string: "import { loadConfig } from \"../config/load\";", new_string: "import { readSettings } from \"../config/load\";" }, null, 37000), result("b4", "The file has been updated.")]);
  await wait(800);
  await emitAll(page, A, [tool("a3", "Read", { file_path: "/mock/projects/alpha/src/settings/theme.ts" }, null, 30000), result("a3", "export const themes = [\"light\", \"dark\"];")]);
  await wait(1000);

  // beat 2: beta finishes while he is in alpha - its pane warms, its row says "your turn"
  await emitAll(page, B, [say("Renamed `loadConfig` to `readSettings` and updated its **2 callers**.", 39000), done(B, 41000, 39000)]);
  mark("2. beta finishes - its pane and row say it waits");
  await wait(1200);
  await emitAll(page, G, [tool("g3", "Edit", { file_path: "/mock/projects/gamma/src/date/format.ts", old_string: "return d.toISOString().slice(0, 10);", new_string: "return d.toLocaleDateString(\"en-CA\");" }, null, 56000), result("g3", "The file has been updated.")]);
  await wait(1600);

  // beat 3: a click on beta's row takes him there; a scroll reads it - the warmth settles and the
  // row turns to its prompt cache ("Ns · warm")
  const betaRow = page.locator("[data-testid='sidebar-session-row']").filter({ hasText: "beta" }).first();
  mark("3. a click on beta's row; he reads it, the row shows its cache");
  await ringClick(page, betaRow);
  await read(page, 1);
  await wait(1500);

  // beat 4: alpha asks for a permission - Claude Code's prompt becomes a card
  await emitAll(page, A, [tool("a4", "Bash", { command: "pnpm vitest run src/settings", description: "Run the settings tests" }, "Checking the theme tests before the change.", 31000)]);
  for (let k = 0; k < 2; k++) {
    await screen(page, A, PERMISSION_SCREEN);
    await wait(250);
  }
  await page.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 });
  mark("4. alpha asks a permission - a card");
  await wait(1000);
  await emitAll(page, G, [tool("g4", "Bash", { command: "pnpm test src/date", description: "Re-run the date tests" }, null, 57000)]);
  await wait(1200);
  const yes = page.locator("[data-testid='pty-auq-option']").first();
  mark("   a click on Yes answers it");
  await ringClick(page, yes);
  await restMouse(page);
  await screen(page, A, RUNNING_SCREEN);
  await wait(800);
  await emitAll(page, A, [result("a4", " ✓ 14 passed")]);
  await wait(800);
  await emitAll(page, A, [tool("a5", "Edit", { file_path: "/mock/projects/alpha/src/settings/SettingsPage.tsx", old_string: "<Section title=\"Appearance\">", new_string: "<Section title=\"Appearance\">\n  <ThemeToggle />" }, null, 32000), result("a5", "The file has been updated.")]);
  await wait(800);
  await emitAll(page, A, [say("Added the toggle under **Appearance**; the settings tests pass.", 33000), done(A, 30000, 33000)]);
  await wait(1000);
  // he reads alpha's answer: the wait is picked up
  await read(page, 0);

  // beat 5: the calm grid - two finished and read, their caches warm; gamma still testing
  mark("5. the calm grid");
  await wait(3000);
  mark("end");
  tEnd = Date.now();
  await cdp.send("Page.stopScreencast");
  await wait(200);
  if (errors.length) throw new Error(`demo: page errors: ${errors.join(" | ")}`);
  const crashed = await page.locator("h1", { hasText: "Render error" }).count();
  if (crashed) throw new Error("demo: the app crashed (ErrorBoundary)");
} catch (e) {
  failed = e;
} finally {
  await ctx.close().catch(() => {});
  await browser.close().catch(() => {});
  server.close();
}

if (failed) {
  console.error(String(failed));
  if (!KEEP) rmSync(FRAMES, { recursive: true, force: true });
  process.exit(1);
}

// ---------- frames -> mp4 and GIF ----------
if (!frames.length) {
  console.error("demo: the screencast sent no frames");
  process.exit(1);
}
// CDP stamps each frame in seconds since the epoch, so the scene's end is on the same clock
// (frames painted after the scene's end, before the screencast stopped, are left out)
const endT = tEnd / 1000;
const kept = frames.filter((f, i) => i === 0 || f.t < endT);
const lines = ["ffconcat version 1.0"];
for (let i = 0; i < kept.length; i++) {
  const next = i + 1 < kept.length ? kept[i + 1].t : Math.max(endT, kept[i].t + 0.1);
  lines.push(`file '${kept[i].file.replace(/\\/g, "/")}'`, `duration ${Math.max(0.001, next - kept[i].t).toFixed(4)}`);
}
// the concat demuxer ignores the last entry's duration unless the file is listed once more
lines.push(`file '${kept[kept.length - 1].file.replace(/\\/g, "/")}'`);
const list = join(FRAMES, "frames.txt");
writeFileSync(list, lines.join("\n"));
console.log(`demo: ${kept.length} frames over ${(endT - kept[0].t).toFixed(1)} s`);

const ff = (args) => {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`demo: ffmpeg failed (${r.status}): ffmpeg ${args.join(" ")}`);
    process.exit(1);
  }
};
const mp4 = join(OUT, "mizar-demo.mp4");
const gif = join(OUT, "mizar-demo.gif");
const palette = join(FRAMES, "palette.png");
const input = ["-f", "concat", "-safe", "0", "-i", list];
ff([...input, "-vf", "fps=30,format=yuv420p", "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-tune", "stillimage", "-movflags", "+faststart", mp4]);
ff([...input, "-vf", `fps=${FPS},palettegen=max_colors=256:stats_mode=diff`, palette]);
ff([...input, "-i", palette, "-lavfi", `fps=${FPS}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`, "-loop", "0", gif]);

const mb = (f) => (statSync(f).size / 1048576).toFixed(2);
console.log(`demo: ${gif} ${mb(gif)} MB`);
console.log(`demo: ${mp4} ${mb(mp4)} MB`);
console.log("demo: beats");
for (const [t, what] of marks) console.log(`  ${t.toFixed(1).padStart(5)} s  ${what}`);
if (KEEP) console.log(`demo: frames kept in ${FRAMES}`);
else rmSync(FRAMES, { recursive: true, force: true });
