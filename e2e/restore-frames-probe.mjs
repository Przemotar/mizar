#!/usr/bin/env node
// B762 (verified 3.12 on the owner's restart: each restored pane showed "empty, then the content, then
// empty again with only the header at the top, then the content"): the REAL re-attach path, which the
// gate's mock restore (scripts/gate/states/89-b762-restore-frames.mjs) cannot be. Windows only.
//
//   node e2e/restore-frames-probe.mjs [--panes 3] [--port 1448] [--cdp 9348] [--bin <audit exe>] [--keep]
//
// The audit instance (its own identifier, config, port; started by WMI so its sessions get the
// session host, as the owner's launcher started from Explorer does) opens N panes on throwaway
// projects, each a real Claude Code session (haiku) with one long reply so the pane scrolls. Then the
// instance dies and starts again, as on his restart: the panes are restored and re-attach to their
// running sessions. From the first frame CDP can reach, every frame records per visible pane whether
// the pane's newest line ("DONE") is INSIDE its visible area. A pane that showed it and then lost it
// is the blink he saw. The instance's [startup-trace] lines are printed too.
//
// FENCES: only processes this probe started are stopped (stopByPid with the owner's launcher and
// hosts as guards); the audit registry is put back; the throwaway folders are removed. The sessions
// run on the owner's Claude Code settings (a session needs its folder's trust to reach Claude Code's
// background), and each project's own .claude/settings.json sets haiku and the default mode.
//
// Exit: 0 measured and no pane lost its newest line · 1 a pane lost it · 3 nothing could be measured.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { removeScratchDir } from "./scratch-dir.mjs";
import { auditBinaryPath, auditConfigDir, backgroundWindowEnv, backgroundWindowHide, mainLauncherPids, pidAlive, stopByPid, scratchRoot, AUDIT_IDENTIFIER } from "./audit-instance.mjs";
import { envBlock, isHostOf } from "./survival-host.mjs";

const LAUNCHER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const value = (n, d) => (argv.indexOf(`--${n}`) >= 0 ? argv[argv.indexOf(`--${n}`) + 1] : d);
const PANES = Number(value("panes", "3"));
const PORT = Number(value("port", "1448"));
const CDP = Number(value("cdp", "9348"));
const APP = resolve(value("bin", auditBinaryPath(LAUNCHER)));
const KEEP = argv.includes("--keep");
const CONFIG = auditConfigDir();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => console.log(s);

if (process.platform !== "win32") {
  log("restore-frames: Windows only (the session host)");
  process.exit(3);
}
if (!existsSync(APP)) {
  log(`restore-frames: no audit exe at ${APP}`);
  process.exit(3);
}

const guardPids = [
  ...mainLauncherPids(),
  ...winProcs().filter((r) => isHostOf(r.exe, "com.ptarkowski.mizar")).map((r) => r.pid),
];
const stop = (pid) => stopByPid(pid, { guardPids });

function winProcs() {
  const out = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress"], { encoding: "utf8", maxBuffer: 64 << 20 });
  try {
    return JSON.parse(out.stdout || "[]").map((r) => ({ pid: r.ProcessId, exe: r.ExecutablePath ?? "", cmd: r.CommandLine ?? "" }));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- the throwaway projects and registry
const root = join(scratchRoot(), `b762-restore-${process.pid}`);
const projects = Array.from({ length: PANES }, (_, i) => ({ id: `b762r${i + 1}`, dir: join(root, `p${i + 1}`) }));
for (const p of projects) {
  mkdirSync(join(p.dir, ".claude"), { recursive: true });
  writeFileSync(join(p.dir, "README.md"), "restore probe project\n");
  writeFileSync(join(p.dir, ".claude", "settings.json"), JSON.stringify({ model: "haiku", permissions: { defaultMode: "default" } }, null, 2));
}
mkdirSync(CONFIG, { recursive: true });
const registry = join(CONFIG, "agents-config.yaml");
const registryBefore = existsSync(registry) ? readFileSync(registry, "utf8") : null;
writeFileSync(
  registry,
  ["agents:", ...projects.flatMap((p) => [`  - id: ${p.id}`, `    label: ${p.id}`, `    working_dir: ${p.dir}`, "    locked: false", "    default_model: haiku", "    default_effort: auto"]), ""].join("\n"),
);
const tokenFile = join(CONFIG, `control-token-${PORT}`);

/** WMI start: outside this shell's job, so the instance gets the session host (survival-probe). */
function start() {
  rmSync(tokenFile, { force: true });
  const envFile = join(CONFIG, "b762-env.json");
  const env = {
    ...process.env,
    ...backgroundWindowEnv(),
    LC_HOOK_PORT: String(PORT),
    LC_AUDIT_DRIVER: "1",
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP} --disable-backgrounding-occluded-windows --disable-renderer-backgrounding`,
    WEBVIEW2_USER_DATA_FOLDER: join(process.env.TEMP ?? ".", `wv2-b762-${CDP}`),
  };
  writeFileSync(envFile, JSON.stringify(envBlock(env)));
  const ps =
    `$env_ = Get-Content -Raw -LiteralPath '${envFile}' | ConvertFrom-Json; ` +
    `$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]${backgroundWindowHide() ? 0 : 1}; EnvironmentVariables = [string[]]$env_ }; ` +
    `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '"${APP}" --audit-driver'; CurrentDirectory = '${LAUNCHER}'; ProcessStartupInformation = $si }; "$($r.ReturnValue) $($r.ProcessId)"`;
  const out = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8" });
  rmSync(envFile, { force: true });
  const m = /^0 (\d+)/m.exec(out.stdout ?? "");
  return m ? Number(m[1]) : null;
}

async function connect(seconds) {
  const t0 = Date.now();
  while (Date.now() - t0 < seconds * 1000) {
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`).catch(() => null);
    if (b) {
      const page = b.contexts()[0]?.pages().find((p) => !/detached|devtools/.test(p.url()));
      if (page) return { browser: b, page, ms: Date.now() - t0 };
      await b.close().catch(() => {});
    }
    await sleep(100);
  }
  return null;
}

/** page.evaluate that waits out the app's own navigations (its first load reloads once). */
async function evaluate(page, fn) {
  for (let i = 0; i < 40; i++) {
    try {
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      return await page.evaluate(fn);
    } catch (e) {
      if (!/context was destroyed|navigation/i.test(String(e?.message))) throw e;
      await sleep(100);
    }
  }
  throw new Error("the page kept navigating");
}

async function orch(path) {
  if (!existsSync(tokenFile)) return null;
  const r = await fetch(`http://127.0.0.1:${PORT}/orchestrator/${path}`, { headers: { "X-Launcher-Token": readFileSync(tokenFile, "utf8").trim() } }).catch(() => null);
  return r ? r.json().catch(() => null) : null;
}

// the in-view sampler, the gate's (89-b762) measure on the real app
const SAMPLER = `(() => {
  window.__b762 = [];
  const t0 = performance.now();
  const inView = (el) => {
    const r = el.getBoundingClientRect();
    if (!r.height) return false;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      if (!/(auto|scroll|hidden)/.test(getComputedStyle(a).overflowY)) continue;
      const b = a.getBoundingClientRect();
      if (r.bottom <= b.top || r.top >= b.bottom) return false;
    }
    return true;
  };
  // the newest line, by its text node (a reply's line is not always its own element)
  const doneInView = (p) => {
    const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!/\\bDONE\\b/.test(n.nodeValue ?? "") || !n.parentElement) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const r = range.getBoundingClientRect();
      if (r.height && inView(n.parentElement) && (() => { for (let a = n.parentElement; a && a !== document.body; a = a.parentElement) { if (!/(auto|scroll|hidden)/.test(getComputedStyle(a).overflowY)) continue; const b = a.getBoundingClientRect(); if (r.bottom <= b.top || r.top >= b.bottom) return false; } return true; })()) return true;
    }
    return false;
  };
  const snap = () => {
    window.__b762.push({ t: Math.round(performance.now() - t0), panes: [...document.querySelectorAll(".lc-pane:not([data-minimized])")].map((p) => {
      const view = p.querySelector("[data-testid='transcript']");
      return {
        done: doneInView(p),
        any: (p.textContent ?? "").includes("DONE"),
        top: view ? Math.round(view.scrollTop) : null,
        sh: view ? view.scrollHeight : null,
        loading: !!p.querySelector("[data-testid='resume-loading']"),
        starting: !!p.querySelector("[data-testid='spawning-overlay']"),
        cover: !!p.querySelector("[data-testid='transcript-last-screen-bridge']"),
        last: !!p.querySelector("[data-testid='transcript-last-screen']"),
      };
    }) });
    if (performance.now() - t0 < 14000) requestAnimationFrame(snap);
  };
  requestAnimationFrame(snap);
})()`;

// a fresh webview profile: no panes of an earlier run are restored with ours
rmSync(join(process.env.TEMP ?? ".", `wv2-b762-${CDP}`), { recursive: true, force: true });
let appPid = null;
let code = 3;
const sids = [];
/** The window's X, then the app's own modal: `choice` (keep | end) - his restart is a close. */
async function closeWith(page, choice) {
  spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${appPid} -ErrorAction SilentlyContinue) | ForEach-Object { $_.CloseMainWindow() | Out-Null }`]);
  for (let i = 0; i < 15; i++) {
    await sleep(1000);
    const btn = page.locator(`[data-testid='confirm-choice-${choice}']`).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click().catch(() => {});
      break;
    }
  }
  for (let i = 0; i < 30 && pidAlive(appPid); i++) await sleep(500);
  return !pidAlive(appPid);
}
let browser = null;
try {
  appPid = start();
  if (!appPid) throw new Error("the audit instance did not start");
  log(`· audit instance pid ${appPid} (${APP})`);
  let c = await connect(60);
  if (!c) throw new Error("no CDP in 60 s");
  ({ browser } = c);
  let page = c.page;
  await sleep(3000);
  await evaluate(page, () => localStorage.setItem("cl-restore-on-start-v1", "true"));
  await page.reload();
  await sleep(4000);

  // ---- N panes, each a real session with a long reply
  for (const p of projects) {
    const before = new Set(((await orch("sessions")) ?? []).map((s) => s.session_id));
    await page.locator(`[data-agent-id="${p.id}"]`).first().click({ timeout: 5000 });
    let sid = null;
    for (let i = 0; i < 45 && !sid; i++) {
      await sleep(1000);
      sid = ((await orch("sessions")) ?? []).map((s) => s.session_id).find((s) => !before.has(s)) ?? null;
    }
    if (!sid) throw new Error(`${p.id}: no session in 45 s`);
    const pane = page.locator(".lc-grid > .lc-pane").last();
    const composer = pane.locator("[data-testid=composer]").first();
    for (let i = 0, quiet = 0; i < 90 && quiet < 6; i++) {
      const card = page.locator("[data-testid=pty-auq-card]").last();
      const text = (await card.isVisible().catch(() => false)) ? await card.innerText().catch(() => "") : "";
      if (/trust this folder/i.test(text)) {
        quiet = 0;
        await card.getByText(/I trust this folder/).first().click().catch(() => {});
      } else quiet = (await composer.isVisible().catch(() => false)) ? quiet + 1 : 0;
      await sleep(1000);
    }
    await composer.click({ timeout: 5000 });
    await composer.fill("Print the numbers 1 to 150, each on its own line, then a last line with the single word DONE. Nothing else.");
    await page.keyboard.press("Enter");
    let done = false;
    for (let i = 0; i < 120 && !done; i++) {
      await sleep(1000);
      done = /\n\s*DONE\s*$/m.test(await pane.innerText().catch(() => "")) && (await pane.innerText()).includes("150");
    }
    sids.push(sid);
    log(`· ${p.id}: session ${sid}, reply ${done ? "in" : "NOT in after 120 s"}`);
    if (!done) throw new Error(`${p.id}: no reply`);
  }
  await sleep(4000);

  // ---- his restart: the instance dies and starts again
  const closed = await closeWith(page, "keep");
  await browser.close().catch(() => {});
  log(`· restart: closed with Keep running: ${closed}${closed ? "" : ` - stopped: ${JSON.stringify(stop(appPid))}`}`);
  await sleep(1500);
  appPid = start();
  if (!appPid) throw new Error("the audit instance did not start again");
  c = await connect(30);
  if (!c) throw new Error("no CDP after the restart");
  ({ browser } = c);
  // the instance has more than one webview: the sampler goes into every page as it appears, and the
  // frames are read from the one that drew panes
  const ctx = browser.contexts()[0];
  const sampled = new Set();
  const inject = async (pg) => {
    if (sampled.has(pg)) return;
    sampled.add(pg);
    await evaluate(pg, SAMPLER).catch(() => {});
  };
  ctx.on("page", (pg) => void inject(pg));
  const until = Date.now() + 3000;
  while (Date.now() < until) {
    for (const pg of ctx.pages()) await inject(pg);
    await sleep(50);
  }
  log(`· sampling from ~${c.ms} ms after the start (CDP attach), ${sampled.size} page(s)`);
  await sleep(13000);
  let frames = [];
  for (const pg of sampled) {
    const f = await evaluate(pg, () => window.__b762 ?? []).catch(() => []);
    if (f.some((x) => x.panes.length)) {
      frames = f;
      page = pg;
    }
  }

  // ---- per pane: after DONE first showed in view, frames without it
  const n = Math.max(0, ...frames.map((f) => f.panes.length));
  let blinked = 0;
  for (let i = 0; i < n; i++) {
    const seq = frames.map((f) => ({ t: f.t, ...(f.panes[i] ?? {}) }));
    const at = seq.findIndex((s) => s.done);
    const gone = at < 0 ? [] : seq.slice(at).filter((s) => !s.done && !s.loading && !s.starting);
    if (gone.length || at < 0) blinked++;
    const kinds = [...new Set(gone.map((s) => `top ${s.top}/${s.sh}${s.cover ? " cover" : ""}${s.last ? " last" : ""}`))].slice(0, 5);
    log(`  pane ${i} (DONE in its text: ${seq.some((x) => x.any)}): newest line in view first at +${at < 0 ? "never" : seq[at].t} ms; lost after it: ${gone.length} frame(s)${gone.length ? ` (+${gone[0].t}..+${gone.at(-1).t} ms; ${kinds.join(", ")})` : ""}; ${frames.length} frames`);
  }
  // the instance's own trace
  const logDir = join(process.env.LOCALAPPDATA ?? "", AUDIT_IDENTIFIER, "logs");
  const file = existsSync(logDir) ? readdirSync(logDir).filter((f) => f.endsWith(".log")).map((f) => join(logDir, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] : null;
  if (file) for (const l of readFileSync(file, "utf8").split("\n").filter((l) => l.includes("[startup-trace]")).slice(-30)) log(`  ${l.slice(l.indexOf("[startup-trace]"))}`);
  code = n === 0 ? 3 : blinked ? 1 : 0;
  log(code === 0 ? "✓ restore-frames: no pane lost its newest line after it showed" : code === 1 ? `✗ restore-frames: ${blinked} pane(s) lost their newest line from view (or never showed it)` : "restore-frames: no pane measured");

  // ---- End: the window's X, then "End N sessions" (their hosts end with them)
  if (!KEEP) log(`· End: ${await closeWith(page, "end")}`);
} catch (e) {
  log(`restore-frames: ${e.message}`);
} finally {
  await browser?.close().catch(() => {});
  if (!KEEP) {
    if (appPid && pidAlive(appPid)) log(`· audit instance: ${stop(appPid).reason}`);
    // what serves OUR sessions only (their ids on the command line: the audit hosts, Claude Code's
    // background PTY hosts and the claude processes), never another process
    await sleep(2000);
    for (const r of winProcs().filter((r) => sids.some((id) => r.cmd.includes(id)) && !r.cmd.includes("restore-frames-probe"))) log(`· our session's process ${r.pid}: ${stop(r.pid).reason}`);
    await sleep(1500);
    if (registryBefore === null) rmSync(registry, { force: true });
    else writeFileSync(registry, registryBefore);
    const cleanup = removeScratchDir(root, scratchRoot());
    log(cleanup.removed ? `· removed ${root}` : `· ${root} left: ${JSON.stringify(cleanup)}`);
  }
}
process.exit(code);
