#!/usr/bin/env node
// T1827 (s852) — cold start to the first clickable project row, split into its phases.
//
// The s849 audit measured 835 ms between the first paint (717 ms) and the first frame with a
// clickable agent row (1 552 ms) and could not say where that time went. This probe starts the
// AUDIT binary (its own identity, config dir, hook port and CDP port), attaches over CDP before the
// first paint, and records on requestAnimationFrame, inside the page, the first frame of each
// phase the boot passes through:
//
//   auth-gate   the "Checking Claude authorization..." gate is on screen
//   sidebar     the project list exists (the gate is gone, the shell mounted)
//   row         a clickable project row exists — "first interactive frame"
//
// plus the document's own paint and navigation timings. All times are ms from spawn(); the
// verdict line is the median of --runs of (row - first-contentful-paint); 0 or below means the row
// was already in the first contentful frame (the rAF time of a frame precedes its presentation).
//
// It stops ONLY the pid it spawned, and refuses to start while another audit instance is running.
//
//   node e2e/coldstart-probe.mjs --exe <audit exe> [--runs 3] [--out <file.json>]
import { spawn, spawnSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { auditBinaryPath, auditConfigDir, backgroundWindowEnv, backgroundWindowHide, isWindows, parseTasklistPids } from "./audit-instance.mjs";

const LAUNCHER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { chromium } = createRequire(join(LAUNCHER, "package.json"))("playwright-core");
const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i > -1 && argv[i + 1] ? argv[i + 1] : d;
};
const EXE = arg("exe", auditBinaryPath(LAUNCHER));
const RUNS = Number(arg("runs", "3"));
const OUT = arg("out", null);
const HOOK_PORT = Number(arg("port", "1447"));
const CDP_PORT = Number(arg("cdp", "9334"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!isWindows()) {
  console.log("SKIP coldstart-probe: CDP attach needs WebView2 (Windows)");
  process.exit(3);
}
if (!existsSync(EXE)) {
  console.log(`SKIP coldstart-probe: no audit binary at ${EXE} (build it: pnpm accept --build-only, or pass --exe)`);
  process.exit(3);
}
const AUDIT_IMAGE = EXE.split(/[\\/]/).pop();
const running = parseTasklistPids(
  spawnSync("tasklist", ["/FI", `IMAGENAME eq ${AUDIT_IMAGE}`, "/FO", "CSV", "/NH"], { encoding: "utf8" }).stdout ?? "",
);
if (running.length) {
  console.log(`SKIP coldstart-probe: ${AUDIT_IMAGE} is already running (pid ${running.join(", ")}); it is not this probe's to stop`);
  process.exit(3);
}

/** Records, inside the page, the first frame of each boot phase (see the header). */
function record(page) {
  return page.evaluate(
    () =>
      new Promise((done) => {
        const abs = () => performance.timeOrigin + performance.now();
        const seen = {
          authGate: null,
          sidebar: null,
          row: null,
          // A phase already on screen when the probe attached is reported as seen-at-attach
          // rather than given a made-up frame time.
          atAttach: {
            authGate: /Checking Claude authorization/.test(document.body?.innerText ?? ""),
            sidebar: !!document.querySelector('[data-testid="sidebar-projects"]'),
            row: !!document.querySelector("[data-agent-id]"),
          },
        };
        const tick = () => {
          const now = abs();
          if (seen.authGate === null && /Checking Claude authorization/.test(document.body?.innerText ?? "")) seen.authGate = now;
          if (seen.sidebar === null && document.querySelector('[data-testid="sidebar-projects"]')) seen.sidebar = now;
          if (seen.row === null && document.querySelector("[data-agent-id]")) seen.row = now;
          if (seen.row !== null || now - performance.timeOrigin > 30000) {
            // The paint entries are written when a frame is PRESENTED; when the row is in the very
            // first contentful frame, its entry does not exist yet on the frame that found the row.
            requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(finish, 100)));
            return;
          }
          requestAnimationFrame(tick);
        };
        const finish = () => {
          const paints = Object.fromEntries(performance.getEntriesByType("paint").map((e) => [e.name, performance.timeOrigin + e.startTime]));
          const nav = performance.getEntriesByType("navigation")[0];
          const scripts = performance
            .getEntriesByType("resource")
            .filter((e) => e.initiatorType === "script" || /\.js$/.test(e.name))
            .map((e) => performance.timeOrigin + e.responseEnd);
          done({
            ...seen,
            timeOrigin: performance.timeOrigin,
            fcp: paints["first-contentful-paint"] ?? null,
            domInteractive: nav ? performance.timeOrigin + nav.domInteractive : null,
            lastScriptLoaded: scripts.length ? Math.max(...scripts) : null,
          });
        };
        tick();
      }),
  );
}

function stopOurs(pid) {
  const r = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { encoding: "utf8" });
  return r.status;
}

async function oneRun(n) {
  const tokenPath = join(auditConfigDir(), `control-token-${HOOK_PORT}`);
  rmSync(tokenPath, { force: true });
  const t0 = Date.now();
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
  let browser = null;
  try {
    for (let i = 0; i < 600 && !browser; i++) {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`).catch(() => null);
      if (!browser) await sleep(25);
    }
    if (!browser) throw new Error("CDP never answered");
    const tAttach = Date.now() - t0;
    let page = null;
    for (let i = 0; i < 200 && !page; i++) {
      page = browser.contexts()[0]?.pages()[0] ?? null;
      if (!page) await sleep(25);
    }
    if (!page) throw new Error("no page");
    // The webview starts on about:blank and then navigates to the app; a recorder installed in
    // the blank document dies with it, so wait for the app's document and retry a lost context.
    let m = null;
    for (let attempt = 0; attempt < 40 && !m; attempt++) {
      if (page.url() === "about:blank") {
        await sleep(10);
        continue;
      }
      m = await record(page).catch((e) => {
        if (/context was destroyed|navigation/i.test(String(e))) return null;
        throw e;
      });
    }
    if (!m) throw new Error("the app document never held still long enough to record");
    const rel = (x) => (x == null ? null : Math.round(x - t0));
    const row = {
      run: n,
      pid,
      cdpAttach_ms: tAttach,
      webviewTimeOrigin_ms: rel(m.timeOrigin),
      domInteractive_ms: rel(m.domInteractive),
      fcp_ms: rel(m.fcp),
      lastScriptLoaded_ms: rel(m.lastScriptLoaded),
      authGate_ms: rel(m.authGate),
      sidebar_ms: rel(m.sidebar),
      row_ms: rel(m.row),
      fcpToRow_ms: m.row != null && m.fcp != null ? Math.round(m.row - m.fcp) : null,
      seenAtAttach: m.atAttach,
    };
    await browser.close().catch(() => {});
    return row;
  } finally {
    const code = stopOurs(pid);
    console.log(`  run ${n}: stopped pid ${pid} (taskkill ${code})`);
    await sleep(3000);
  }
}

const rows = [];
for (let n = 1; n <= RUNS; n++) {
  try {
    const r = await oneRun(n);
    rows.push(r);
    console.log(`  run ${n}: ${JSON.stringify(r)}`);
  } catch (e) {
    rows.push({ run: n, error: String(e) });
    console.log(`  run ${n}: FAILED ${e}`);
  }
}
if (OUT) writeFileSync(OUT, JSON.stringify({ exe: EXE, rows }, null, 2));
const med = (k) => {
  const v = rows.map((r) => r[k]).filter((x) => typeof x === "number").sort((a, b) => a - b);
  return v.length ? v[Math.floor((v.length - 1) / 2)] : null;
};
const ok = rows.filter((r) => typeof r.fcpToRow_ms === "number").length;
const summary = ["fcp_ms", "authGate_ms", "sidebar_ms", "row_ms", "fcpToRow_ms"].map((k) => `${k} ${med(k)}`).join(" · ");
if (ok < RUNS) {
  console.log(`FAIL coldstart-probe: ${RUNS - ok} of ${RUNS} run(s) produced no first-row time · ${summary}`);
  process.exit(1);
}
console.log(`PASS coldstart-probe: median of ${RUNS} · ${summary}`);
