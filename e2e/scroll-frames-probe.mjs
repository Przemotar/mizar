#!/usr/bin/env node
// T1827 (s852) — scroll frame times of a LONG REAL conversation inside the release audit build.
//
// The headless harness (`scripts/perf-harness.mjs`) runs the built frontend in a browser; this
// probe runs the same measurement where the owner reads: the audit binary's own WebView2 window,
// on this machine's display (its refresh rate is what requestAnimationFrame follows). One launch:
//
//   1. the audit instance's registry gets one project, a fresh throwaway dir under
//      scratchRoot() (~/.claude-launcher-audit/scratch, B359; the audit identity's config dir is
//      its own, auditConfigDir(), never the main one);
//   2. the probe starts the audit binary (own identity, hook port, CDP port), opens one pane
//      (Claude Code boots; nothing is typed, no model turn is spent);
//   3. a real session transcript (--fixture, read-only) is pushed through the e2e seam
//      `lc-probe-stream-line` — the same parseStreamLine -> handleEvent path the transport uses;
//   4. the s849 audit method: 40 CDP wheel events of 500 px, 30 ms apart, up then down, 3 times,
//      with a requestAnimationFrame recorder in the page (CDP input, never OS input);
//   5. it stops ONLY the pid it started (its tree: the pane's claude.exe is its child).
//
//   node e2e/scroll-frames-probe.mjs --exe <audit exe> --fixture <session.jsonl> [--out <file.json>]
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { auditBinaryPath, auditConfigDir, backgroundWindowEnv, backgroundWindowHide, isWindows, parseTasklistPids, scratchRoot } from "./audit-instance.mjs";

const LAUNCHER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { chromium } = createRequire(join(LAUNCHER, "package.json"))("playwright-core");
const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i > -1 && argv[i + 1] ? argv[i + 1] : d;
};
const EXE = arg("exe", auditBinaryPath(LAUNCHER));
const FIXTURE = arg("fixture", null);
const OUT = arg("out", null);
const HOOK_PORT = Number(arg("port", "1447"));
const CDP_PORT = Number(arg("cdp", "9334"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (m) => console.log(`[scroll-frames] ${m}`);

if (!isWindows()) {
  console.log("SKIP scroll-frames-probe: CDP attach needs WebView2 (Windows)");
  process.exit(3);
}
if (!existsSync(EXE)) {
  console.log(`SKIP scroll-frames-probe: no audit binary at ${EXE}`);
  process.exit(3);
}
if (!FIXTURE || !existsSync(FIXTURE)) {
  console.log("SKIP scroll-frames-probe: --fixture <a Claude Code session .jsonl> is required");
  process.exit(3);
}
const AUDIT_IMAGE = EXE.split(/[\\/]/).pop();
const running = parseTasklistPids(
  spawnSync("tasklist", ["/FI", `IMAGENAME eq ${AUDIT_IMAGE}`, "/FO", "CSV", "/NH"], { encoding: "utf8" }).stdout ?? "",
);
if (running.length) {
  console.log(`SKIP scroll-frames-probe: ${AUDIT_IMAGE} is already running (pid ${running.join(", ")}); it is not this probe's to stop`);
  process.exit(3);
}

// The transcript records the pane renders, as stream-json lines (same filter as the harness).
const records = [];
for (const raw of readFileSync(FIXTURE, "utf8").split("\n")) {
  if (!raw.trim()) continue;
  let rec;
  try {
    rec = JSON.parse(raw);
  } catch {
    continue;
  }
  if ((rec.type === "assistant" || rec.type === "user") && rec.message?.content) {
    records.push(JSON.stringify({ type: rec.type, message: rec.message }));
  }
}

const CONFIG_DIR = auditConfigDir();
const PROJECT_DIR = join(scratchRoot(), `perf-project-${process.pid}`); // B359
mkdirSync(PROJECT_DIR, { recursive: true });
writeFileSync(join(PROJECT_DIR, "README.md"), "scroll-frames probe project\n");
mkdirSync(CONFIG_DIR, { recursive: true });
writeFileSync(
  join(CONFIG_DIR, "agents-config.yaml"),
  [
    "agents:",
    "  - id: perf",
    "    label: Perf",
    `    working_dir: ${PROJECT_DIR}`,
    "    locked: false",
    "    default_model: haiku-4-5",
    '    default_permission: "on"',
    "    default_effort: auto",
    "",
  ].join("\n"),
);

const tokenPath = join(CONFIG_DIR, `control-token-${HOOK_PORT}`);
rmSync(tokenPath, { force: true });
const child = spawn(EXE, [], {
  windowsHide: backgroundWindowHide(),
  detached: true,
  stdio: "ignore",
  env: {
    ...process.env,
    ...backgroundWindowEnv(),
    LC_HOOK_PORT: String(HOOK_PORT),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT} --disable-backgrounding-occluded-windows --disable-renderer-backgrounding`,
  },
});
child.unref();
const pid = child.pid;
say(`started pid ${pid}; fixture ${records.length} records`);

let verdict = "FAIL scroll-frames-probe: did not reach the measurement";
let result = null;
let browser = null;
try {
  for (let i = 0; i < 600 && !browser; i++) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`).catch(() => null);
    if (!browser) await sleep(50);
  }
  if (!browser) throw new Error("CDP never answered");
  let page = null;
  for (let i = 0; i < 200 && !page; i++) {
    page = browser.contexts()[0]?.pages().find((p) => p.url() !== "about:blank") ?? null;
    if (!page) await sleep(50);
  }
  if (!page) throw new Error("no app page");
  await page.waitForFunction(() => !!document.querySelector('[data-agent-id="perf"]'), null, { timeout: 30000 });
  for (let i = 0; i < 100 && !existsSync(tokenPath); i++) await sleep(100);
  const token = readFileSync(tokenPath, "utf8").trim();
  const sessions = async () => {
    const r = await fetch(`http://127.0.0.1:${HOOK_PORT}/orchestrator/sessions`, { headers: { "X-Launcher-Token": token } });
    return (await r.json().catch(() => null)) ?? [];
  };
  // Dismiss the first-run onboarding card if this identity has never been opened.
  await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => /Got it/.test(b.textContent ?? ""))?.click());
  let sid = null;
  for (let i = 0; i < 40 && !sid; i++) {
    if (i % 5 === 0) await page.evaluate(() => document.querySelector('[data-agent-id="perf"]')?.click());
    await sleep(1000);
    const s = await sessions();
    sid = s.length ? s[s.length - 1].session_id : null;
  }
  if (!sid) throw new Error("the pane never got a session");
  await page.waitForFunction(() => !!document.querySelector('[data-testid="transcript"]'), null, { timeout: 30000 });
  await sleep(3000);
  say(`pane session ${sid}; pushing the transcript`);
  await page.evaluate(() => {
    window.__LC_E2E__ = true;
  });
  const CHUNK = 25;
  for (let off = 0; off < records.length; off += CHUNK) {
    await page.evaluate(
      ([s, lines]) =>
        new Promise((done) => {
          for (const line of lines) window.dispatchEvent(new CustomEvent("lc-probe-stream-line", { detail: { sessionId: s, line } }));
          requestAnimationFrame(() => requestAnimationFrame(() => done()));
        }),
      [sid, records.slice(off, off + CHUNK)],
    );
  }
  await sleep(4000);
  const fx = await page.evaluate(() => ({
    rows: document.querySelectorAll('[data-testid="transcript"] [data-index]').length,
    scrollHeight: document.querySelector('[data-testid="transcript"]')?.scrollHeight ?? null,
    nodes: document.getElementsByTagName("*").length,
  }));
  say(`rendered: ${JSON.stringify(fx)}`);
  if (!fx.scrollHeight || fx.scrollHeight < 20000) throw new Error(`the transcript did not render long (${JSON.stringify(fx)})`);

  const box = await page.evaluate(() => {
    const r = document.querySelector('[data-testid="transcript"]').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  const passes = [];
  for (let rep = 1; rep <= 3; rep++) {
    for (const dir of [-1, 1]) {
      await page.evaluate(() => {
        window.__lcFrames = [];
        window.__lcRun = true;
        let last = performance.now();
        const tick = (now) => {
          window.__lcFrames.push(now - last);
          last = now;
          if (window.__lcRun) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await page.mouse.move(box.x, box.y);
      for (let i = 0; i < 40; i++) {
        await page.mouse.wheel(0, dir * 500);
        await sleep(30);
      }
      await sleep(600);
      const frames = await page.evaluate(() => {
        window.__lcRun = false;
        return window.__lcFrames.slice(1);
      });
      const sorted = [...frames].sort((x, y) => x - y);
      const pct = (p) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] * 10) / 10;
      const row = {
        rep,
        direction: dir < 0 ? "up" : "down",
        frames: frames.length,
        median_ms: pct(0.5),
        p95_ms: pct(0.95),
        max_ms: Math.round(sorted[sorted.length - 1] * 10) / 10,
        over16_7_pct: Math.round((frames.filter((f) => f > 16.7).length / frames.length) * 1000) / 10,
        over33_4: frames.filter((f) => f > 33.4).length,
      };
      passes.push(row);
      say(`scroll ${JSON.stringify(row)}`);
    }
  }
  const med = (xs) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)];
  const up = passes.filter((p) => p.direction === "up");
  result = { exe: EXE, fixtureRecords: records.length, rendered: fx, passes };
  verdict =
    `PASS scroll-frames-probe: ${passes.length} passes · p95 median ${med(passes.map((p) => p.p95_ms))} ms` +
    ` (up ${med(up.map((p) => p.p95_ms))}) · frames > 16.7 ms median ${med(passes.map((p) => p.over16_7_pct))} %` +
    ` · frame median ${med(passes.map((p) => p.median_ms))} ms`;
} catch (e) {
  verdict = `FAIL scroll-frames-probe: ${e}`;
} finally {
  await browser?.close().catch(() => {});
  const r = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { encoding: "utf8" });
  say(`stopped pid ${pid} (taskkill ${r.status})`);
}
if (OUT && result) writeFileSync(OUT, JSON.stringify(result, null, 2));
console.log(verdict);
process.exit(verdict.startsWith("PASS") ? 0 : 1);
