#!/usr/bin/env node
// s813 probe — the window would not close (X / taskbar-Close "did nothing"), TWICE, including on a
// binary carrying the hardened close-guard. This drives the REAL exe over CDP, spawns one session
// (so the guard's live>0 branch arms), then sends WM_CLOSE exactly like the taskbar does and
// records what actually happens: does the confirm modal appear in the DOM, what lands in the
// console, does a second WM_CLOSE destroy the window. Evidence collector, not a pass/fail gate.
//
// Usage: node e2e/close-guard-probe.mjs [--exe <path>] [--port 9223] [--agent alpha]

import { chromium } from "playwright-core";
import { spawn, execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  refuseIfLauncherLive,
  rememberStartedPid,
  startedPidOrNull,
  stopStarted,
} from "./probe-guard.mjs";
import { backgroundWindowEnv, backgroundWindowHide } from "./audit-instance.mjs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const PORT = Number(arg("port", 9223));
const AGENT = arg("agent", "alpha");
const EXE = arg("exe", join(process.cwd(), "src-tauri", "target", "release", "claude-launcher.exe"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (m) => console.log(`[probe] ${m}`);

const wmClose = () => {
  // WM_CLOSE via CloseMainWindow — the same message the taskbar "Close" sends. No focus theft.
  execSync(
    `powershell -NoProfile -Command "(Get-Process -Id ${startedPidOrNull() ?? 0} -ErrorAction SilentlyContinue) | ForEach-Object { $_.CloseMainWindow() | Out-Null }"`,
    { stdio: "ignore" },
  );
};
const processAlive = () => {
  try {
    const out = execSync(`tasklist /FI "IMAGENAME eq claude-launcher.exe"`, { encoding: "utf8" });
    return /claude-launcher/i.test(out);
  } catch {
    return false;
  }
};

async function main() {
  // T1786 attempt 2: never run beside a launcher this probe did not start.
  refuseIfLauncherLive("close-guard-probe");
  if (!existsSync(EXE)) {
    console.error(`no exe at ${EXE}`);
    process.exit(1);
  }
  if (processAlive()) {
    console.error("a launcher instance is already running — aborting (will not touch it)");
    process.exit(1);
  }

  const child = spawn(EXE, [], {
    windowsHide: backgroundWindowHide(),
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      ...backgroundWindowEnv(),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT} --disable-backgrounding-occluded-windows --disable-renderer-backgrounding`,
      WEBVIEW2_USER_DATA_FOLDER: join(process.env.TEMP || ".", `wv2-launcher-probe-${PORT}`),
    },
  });
  rememberStartedPid(child.pid);
  child.unref();

  let browser = null;
  for (let i = 0; i < 30 && !browser; i++) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`).catch(() => null);
    if (!browser) await sleep(1000);
  }
  if (!browser) {
    console.error("could not attach CDP");
    process.exit(1);
  }
  const page = browser.contexts()[0].pages()[0];

  // Console + page errors are the core evidence — the guard swallows the close BEFORE any UI.
  page.on("console", (msg) => say(`console.${msg.type()}: ${msg.text()}`));
  page.on("pageerror", (err) => say(`PAGEERROR: ${err.message}`));

  await page.waitForFunction(
    (a) => Boolean(document.querySelector(`button[title='Open new session ${a}']`)),
    AGENT,
    { timeout: 30_000 },
  );
  say("UI up — spawning one session so the guard arms (live>0)");
  await page.evaluate(
    (a) => document.querySelector(`button[title='Open new session ${a}']`).click(),
    AGENT,
  );
  // Wait for the pane to exist + give the spawn a moment to register a session.
  await page.waitForFunction(() => Boolean(document.querySelector(".lc-pane")), null, {
    timeout: 30_000,
  });
  await sleep(6000);

  const domSnapshot = async (label) => {
    const s = await page
      .evaluate(() => ({
        confirmHost: Boolean(document.querySelector("[data-testid='confirm-host']")),
        confirmText:
          document.querySelector("[data-testid='confirm-host'] p")?.textContent ?? null,
        panes: document.querySelectorAll(".lc-pane").length,
      }))
      .catch((e) => ({ error: String(e) }));
    say(`${label}: ${JSON.stringify(s)}`);
    return s;
  };

  await domSnapshot("before WM_CLOSE #1");
  say("sending WM_CLOSE #1");
  wmClose();
  await sleep(1500);
  const afterFirst = await domSnapshot("after WM_CLOSE #1 (+1.5s)").catch(() => null);
  say(`process alive after #1: ${processAlive()}`);

  say("sending WM_CLOSE #2 (the hardened guard promises destroy here)");
  wmClose();
  await sleep(2000);
  const aliveAfterSecond = processAlive();
  say(`process alive after #2: ${aliveAfterSecond}`);
  if (aliveAfterSecond) {
    await domSnapshot("after WM_CLOSE #2 — window still alive").catch(() => null);
    say("cleaning up: stopping the pid this probe started");
    stopStarted();
  }
  say(`VERDICT: modal after #1 = ${JSON.stringify(afterFirst)}; second-close closed = ${!aliveAfterSecond}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  stopStarted();
  process.exit(1);
});
