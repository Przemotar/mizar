#!/usr/bin/env node
// T1895 (s853) — replay a live-checklist item in the AUDIT instance and leave before/after evidence
// the owner approves by eye, instead of re-enacting the scenario himself.
//
// What it does: starts the audit binary (own identity, config dir, hook port and CDP port — it can
// neither reach nor signal the owner's launcher), gives it throwaway projects, and runs each
// scenario of the registry below: setup → PNG before → action (with optional motion frames) → PNG
// after → a measured assertion. Then one static page, `index.html`, next to the images.
//
// What it never does: spawn a `claude` session or type into one. No scenario clicks a project row
// (that is what starts a session); the run ends by asking the instance's own orchestrator how many
// sessions exist and FAILS unless the answer is 0 — so "0 model tokens" is measured, not promised.
//
// Input is CDP `Input.dispatchMouseEvent` into the webview (playwright's `page.mouse`): no OS
// cursor, no focus steal. Windows only (WebView2 speaks CDP; WKWebView does not).
//
//   node e2e/live-check-probe.mjs [--out <dir>] [--only T1861] [--build] [--exe <audit exe>]
//                                 [--port 1448] [--cdp 9336] [--build-timeout-min 20]
//
// Exit: 0 every scenario passed, 0 sessions, the owner's launcher alive · 1 a check failed · 3
// nothing could run (not a pass).

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  auditBinaryPath,
  auditBuildCommand,
  auditConfigDir,
  backgroundWindowEnv,
  backgroundWindowHide,
  isWindows,
  mainLauncherPids,
  parseTasklistPids,
  pidAlive,
  stopByPid, scratchRoot } from "./audit-instance.mjs";
import { medianGap, renderPage, verdictLabel } from "./live-check-page.mjs";
import { removeScratchDir, scratchCleanupLine } from "./scratch-dir.mjs";

const LAUNCHER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { chromium } = createRequire(join(LAUNCHER, "package.json"))("playwright-core");
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const arg = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i > -1 && argv[i + 1] ? argv[i + 1] : d;
};
const OUT = resolve(arg("out", join(LAUNCHER, "screenshots", "live-check")));
const EXE = arg("exe", auditBinaryPath(LAUNCHER));
const HOOK_PORT = Number(arg("port", "1448"));
const CDP_PORT = Number(arg("cdp", "9336"));
const ONLY = arg("only", null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t = () => Date.now();

function die(reason) {
  console.log(`SKIP live-check-probe: ${reason}`);
  process.exit(3);
}

// ------------------------------------------------------------------ the scenario registry
// One entry per checklist item. `run(ctx)` gets `{ page, shot, frames }` and returns
// `{ ok, detail }`; `shot("before"|"after")` writes `<id>-<name>.png`, `frames.capture()` one
// motion frame. Keep each scenario free of model turns: never click `[data-agent-id]`.

const SETTINGS_BTN = 'button[title^="Project settings"]';
const SETTINGS = '[role=dialog][aria-label="Project settings"]';
const CONFIRM = '[role=dialog][aria-label="Confirm"]';
const REMOVE_BTN = '[title="Remove project from launcher (folder stays on disk)"]';

async function openSettings(page) {
  await page.click(SETTINGS_BTN);
  await page.waitForSelector(SETTINGS, { timeout: 5000 });
  await sleep(400); // the dialog's enter transition
}

async function closeDialogs(page) {
  for (let i = 0; i < 3; i++) {
    if (!(await page.$('[role=dialog]'))) return;
    await page.keyboard.press("Escape");
    await sleep(250);
  }
}

const rowOrder = (page) =>
  page.$$eval("[data-project-row]", (rows) => rows.map((r) => r.getAttribute("data-project-row")));

const SCENARIOS = [
  {
    id: "T1861",
    look: "Project settings → Remove: the confirmation dialog must be ABOVE the settings dialog (on top, sharp, clickable).",
    async run({ page, shot }) {
      await openSettings(page);
      await shot("before");
      await page.click(`${SETTINGS} ${REMOVE_BTN}`);
      await page.waitForSelector(CONFIRM, { timeout: 5000 });
      await sleep(400);
      await shot("after");
      // Measured, not assumed: the confirm's backdrop is above the settings backdrop, and the
      // element the user would hit at the confirm's centre belongs to the confirm.
      const m = await page.evaluate(
        ({ s, c }) => {
          const settings = document.querySelector(s);
          const confirm = document.querySelector(c);
          const z = (el) => Number(getComputedStyle(el.parentElement).zIndex);
          const r = confirm.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { zSettings: z(settings), zConfirm: z(confirm), hitInConfirm: confirm.contains(hit) };
        },
        { s: SETTINGS, c: CONFIRM },
      );
      // Cancel the confirm (Esc), never confirm: nothing is removed.
      await closeDialogs(page);
      const ok = m.zConfirm > m.zSettings && m.hitInConfirm;
      return {
        ok,
        detail: `confirm z-index ${m.zConfirm} vs settings ${m.zSettings}; the point at the confirm's centre ${
          m.hitInConfirm ? "belongs to the confirm" : "belongs to something ELSE"
        }`,
      };
    },
  },
  {
    id: "T1863",
    look: "Project settings → dragging a project by its handle: the drop line shows, and after the drop the project stands in its new place.",
    async run({ page, shot, frames }) {
      await openSettings(page);
      const before = await rowOrder(page);
      await shot("before");
      const dragged = before[0];
      const grip = await page.$(`[data-project-row="${dragged}"] button[title="Drag to reorder"]`);
      const target = await page.$(`[data-project-row="${before[before.length - 1]}"]`);
      const g = await grip.boundingBox();
      const tb = await target.boundingBox();
      const x = g.x + g.width / 2;
      const y0 = g.y + g.height / 2;
      const y1 = tb.y + tb.height * 0.75; // below the last row's middle = the gap after it
      await page.mouse.move(x, y0);
      await page.mouse.down();
      await frames.capture();
      const STEPS = 10;
      for (let i = 1; i <= STEPS; i++) {
        await page.mouse.move(x, y0 + ((y1 - y0) * i) / STEPS, { steps: 3 });
        await frames.capture();
      }
      await page.mouse.up();
      await sleep(300);
      await frames.capture();
      const after = await rowOrder(page);
      await shot("after");
      await closeDialogs(page);
      const ok = after[after.length - 1] === dragged && after.length === before.length;
      return {
        ok,
        detail: `order before [${before.join(", ")}] → after [${after.join(", ")}] (dragged ${dragged} below the last row)`,
      };
    },
  },
];

// ------------------------------------------------------------------ preconditions
if (!isWindows()) die("CDP needs WebView2 (Windows); on macOS the UI driver has no drag verb yet");
const PROTECTED = mainLauncherPids();
const AUDIT_IMAGE = EXE.split(/[\\/]/).pop();
const auditRunning = parseTasklistPids(
  spawnSync("tasklist", ["/FI", `IMAGENAME eq ${AUDIT_IMAGE}`, "/FO", "CSV", "/NH"], { encoding: "utf8" }).stdout ?? "",
);
if (auditRunning.length) {
  die(`${AUDIT_IMAGE} is already running (pid ${auditRunning.join(", ")}); it shares this identity's mutex and is not ours to stop`);
}

const measures = { buildSeconds: null, binaryBuiltAt: null };
if (flag("build") || !existsSync(EXE)) {
  const { cmd, args, env } = auditBuildCommand(LAUNCHER);
  const ceiling = Number(arg("build-timeout-min", "20")) * 60_000;
  console.log(`· building the audit binary (${cmd} ${args.join(" ")}) …`);
  const t0 = t();
  const b = spawnSync(cmd, args, { cwd: LAUNCHER, env: { ...process.env, ...env }, stdio: "inherit", shell: true, timeout: ceiling });
  measures.buildSeconds = Math.round((t() - t0) / 1000);
  if (b.status !== 0) die(`audit build exited ${b.status} after ${measures.buildSeconds} s`);
}
if (!existsSync(EXE)) die(`no audit binary at ${EXE}`);
measures.binaryBuiltAt = statSync(EXE).mtime.toISOString();
const commit = spawnSync("git", ["-C", LAUNCHER, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).stdout?.trim();

// ------------------------------------------------------------------ throwaway projects
const SCRATCH_ROOT = scratchRoot(); // B359: never the main copy's ~/.claude-launcher
const SCRATCH = join(SCRATCH_ROOT, `live-check-${process.pid}`);
const PROJECTS = ["alpha", "beta", "gamma", "delta"];
for (const p of PROJECTS) {
  mkdirSync(join(SCRATCH, p), { recursive: true });
  writeFileSync(join(SCRATCH, p, "README.md"), "live-check throwaway project\n");
}
const CONFIG_DIR = auditConfigDir();
mkdirSync(CONFIG_DIR, { recursive: true });
const REGISTRY = join(CONFIG_DIR, "agents-config.yaml");
const previousRegistry = existsSync(REGISTRY) ? readFileSync(REGISTRY, "utf8") : null;
writeFileSync(
  REGISTRY,
  [
    "agents:",
    ...PROJECTS.flatMap((p) => [
      `  - id: ${p}`,
      `    label: ${p}`,
      `    working_dir: ${join(SCRATCH, p)}`,
      "    locked: false",
      "",
    ]),
  ].join("\n"),
);

// ------------------------------------------------------------------ start the audit instance
mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (/\.(png|jpg|html|json)$/.test(f)) rmSync(join(OUT, f));
const tokenPath = join(CONFIG_DIR, `control-token-${HOOK_PORT}`);
rmSync(tokenPath, { force: true });
// A fresh WebView2 profile per run: localStorage (project order, sidebar cap) starts empty, so the
// "before" state is the same on every run.
const WV2_DATA = join(tmpdir(), `wv2-live-check-${process.pid}`);
const tStart = t();
const app = spawn(EXE, [], {
  windowsHide: backgroundWindowHide(),
  detached: true,
  stdio: "ignore",
  env: {
    ...process.env,
    ...backgroundWindowEnv(),
    LC_HOOK_PORT: String(HOOK_PORT),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT} --disable-backgrounding-occluded-windows --disable-renderer-backgrounding`,
    WEBVIEW2_USER_DATA_FOLDER: WV2_DATA,
  },
});
app.unref();

const results = [];
let sessions = null;
let fatal = null;
let browser = null;
try {
  for (let i = 0; i < 300 && !browser; i++) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`).catch(() => null);
    if (!browser) await sleep(100);
  }
  if (!browser) throw new Error(`CDP never answered on ${CDP_PORT}`);
  let page = null;
  for (let i = 0; i < 100 && !page; i++) {
    page = browser.contexts()[0]?.pages().find((p) => p.url() !== "about:blank") ?? null;
    if (!page) await sleep(100);
  }
  if (!page) throw new Error("no app page");
  await page.waitForFunction((n) => document.querySelectorAll("[data-agent-id]").length >= n, PROJECTS.length, {
    timeout: 30000,
  });
  // A fresh profile shows the first-run "Welcome to the launcher" dialog over everything (measured:
  // it swallowed the first scenario's click for 30 s). Dismissed here, once, by its own button.
  const welcome = await page
    .waitForSelector('[role=dialog] button:has-text("Got it")', { timeout: 3000 })
    .catch(() => null);
  if (welcome) {
    await welcome.click();
    await page.waitForSelector('[role=dialog]', { state: "detached", timeout: 3000 }).catch(() => {});
  }
  await sleep(800);
  measures.appReadySeconds = Math.round((t() - tStart) / 100) / 10;

  for (const sc of SCENARIOS) {
    if (ONLY && !sc.id.includes(ONLY)) continue;
    const t0 = t();
    const files = {};
    const stamps = [];
    const frameFiles = [];
    const shot = async (name) => {
      files[name] = `${sc.id}-${name}.png`;
      await page.screenshot({ path: join(OUT, files[name]) });
    };
    const frames = {
      capture: async () => {
        const f = `${sc.id}-frame-${String(frameFiles.length).padStart(2, "0")}.jpg`;
        await page.screenshot({ path: join(OUT, f), type: "jpeg", quality: 70 });
        stamps.push(t());
        frameFiles.push(f);
      },
    };
    let r;
    try {
      r = await sc.run({ page, shot, frames });
    } catch (e) {
      r = { ok: false, detail: `scenario threw: ${String(e).split("\n")[0]}` };
      await shot(files.before ? "error" : "before").catch(() => {});
      await closeDialogs(page).catch(() => {});
    }
    const wallMs = t() - t0;
    results.push({
      id: sc.id,
      look: sc.look,
      ok: r.ok && Boolean(files.before && files.after),
      detail: r.detail,
      wallMs,
      before: files.before,
      after: files.after,
      frames: frameFiles.length ? frameFiles : undefined,
      frameGapMs: medianGap(stamps) ?? undefined,
    });
    console.log(`${verdictLabel(results.at(-1).ok)}  ${sc.id} — ${r.detail} · ${wallMs} ms`);
  }

  // The token question, answered by the instance itself: how many claude sessions exist.
  const token = existsSync(tokenPath) ? readFileSync(tokenPath, "utf8").trim() : null;
  if (token) {
    const res = await fetch(`http://127.0.0.1:${HOOK_PORT}/orchestrator/sessions`, {
      headers: { "X-Launcher-Token": token },
    }).catch(() => null);
    const list = res ? await res.json().catch(() => null) : null;
    sessions = Array.isArray(list) ? list.length : null;
  }
} catch (e) {
  fatal = String(e).split("\n")[0];
} finally {
  await browser?.close().catch(() => {});
  const stop = stopByPid(app.pid, { guardPids: PROTECTED });
  console.log(`· audit instance stopped — ${stop.reason}`);
  if (previousRegistry !== null) writeFileSync(REGISTRY, previousRegistry);
  const cleanup = removeScratchDir(SCRATCH, SCRATCH_ROOT);
  if (!cleanup.removed && scratchCleanupLine(cleanup)) console.log(scratchCleanupLine(cleanup));
  rmSync(WV2_DATA, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

// ------------------------------------------------------------------ the page + the numbers
const bytes = readdirSync(OUT).reduce((s, f) => s + statSync(join(OUT, f)).size, 0);
measures.totalSeconds = Math.round((t() - tStart) / 100) / 10;
measures.evidenceMB = Math.round((bytes / 1048576) * 100) / 100;
measures.claudeSessions = sessions;
const ownerAlive = PROTECTED.filter((p) => pidAlive(p));
writeFileSync(
  join(OUT, "index.html"),
  renderPage(results, {
    title: "Launcher: live check (T1895 probe)",
    generatedAt: new Date().toISOString(),
    commit,
    binary: `audit binary built ${measures.binaryBuiltAt}`,
    notes: [
      `Audit instance (its own identity, port ${HOOK_PORT}); your launcher was not touched.`,
      `Claude sessions during the probe: ${sessions ?? "unknown"} (0 = zero model tokens).`,
      `App start to ready: ${measures.appReadySeconds ?? "?"} s; whole probe: ${measures.totalSeconds} s; evidence: ${measures.evidenceMB} MB.`,
    ],
  }),
);
writeFileSync(join(OUT, "measures.json"), JSON.stringify({ measures, results }, null, 2));

console.log(`\n— live-check —`);
console.log(`measures: ${JSON.stringify(measures)}`);
console.log(`page: ${join(OUT, "index.html")}`);
const problems = [];
if (fatal) problems.push(`run aborted: ${fatal}`);
if (!results.length) problems.push("no scenario ran");
if (results.some((r) => !r.ok)) problems.push("a scenario failed");
if (sessions !== 0) problems.push(`claude sessions = ${sessions ?? "unknown"} (must be 0: this probe spends no model turn)`);
if (ownerAlive.length !== PROTECTED.length) problems.push("the owner's launcher pid is gone");
if (PROTECTED.length) console.log(`owner's launcher pids ${PROTECTED.join(", ")}: alive after [${ownerAlive.join(", ")}]`);
if (problems.length) {
  console.log(`RESULT: FAIL — ${problems.join("; ")}`);
  process.exit(fatal && !results.length ? 3 : 1);
}
console.log(`RESULT: PASS — ${results.length} item(s), 0 claude sessions`);
