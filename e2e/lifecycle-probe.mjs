#!/usr/bin/env node
// B3/B8 (s813-batch) — SESSION + WINDOW LIFECYCLE GATE.
//
// Promoted from `close-guard-probe.mjs` (which stays as-is: an evidence collector that always
// exits 0). This one is a GATE — every check is pass/fail and a failure exits non-zero.
//
// WHAT IT GUARDS, AND WHY EACH CHECK EARNED ITS PLACE
//
//   1. ACL DENIALS ARE FATAL. s813's unclosable window was `getCurrentWindow().destroy()` being
//      rejected with "window|destroy not allowed by ACL". Every window call site is `void`-ed or
//      sits in an empty catch, so the ONLY trace was a console rejection nobody was reading. This
//      probe reads it. `src/__tests__/capabilities-contract.test.ts` is the static half; this is
//      the half that catches a permission a static scan cannot derive.
//
//   2. THE WINDOW MUST CLOSE. Two WM_CLOSE messages — exactly what the taskbar sends — must end
//      the process. An unclosable window is the worst failure this app has shipped, and it shipped
//      twice, including once on a binary that already carried a "hardened" close guard.
//
//   3. NO ORPHANED `claude` CHILD. `close_session` removes the registry entry before the kill, so a
//      failed kill leaves a live claude the launcher can no longer address: it holds its checkout
//      (tripping the occupancy guard on the next spawn) and nothing says so. Until B3 the kill was
//      `let _ = child.kill()` — unobservable by construction. This is the only place that failure
//      can be seen at all.
//
// The orphan check counts `claude.exe` processes BEFORE spawning and requires the count to return
// to the baseline afterwards, so a developer's own running claude sessions do not fail the gate.
//
// Usage: node e2e/lifecycle-probe.mjs [--exe <path>] [--port 9225] [--agent alpha]
// Exit 0 = every check held. Exit 1 = a named failure. Windows-only (CDP needs WebView2).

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
const PORT = Number(arg("port", 9225));
const AGENT = arg("agent", "alpha");
const EXE = arg("exe", join(process.cwd(), "src-tauri", "target", "release", "claude-launcher.exe"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (m) => console.log(`[lifecycle] ${m}`);

let failures = 0;
function check(name, ok, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

/** WM_CLOSE via CloseMainWindow — the same message the taskbar "Close" sends. No focus theft. */
const wmClose = () => {
  execSync(
    `powershell -NoProfile -Command "(Get-Process -Id ${startedPidOrNull() ?? 0} -ErrorAction SilentlyContinue) | ForEach-Object { $_.CloseMainWindow() | Out-Null }"`,
    { stdio: "ignore" },
  );
};

const countProcesses = (image) => {
  try {
    const out = execSync(`tasklist /FI "IMAGENAME eq ${image}" /NH`, { encoding: "utf8" });
    return out.split(/\r?\n/).filter((l) => new RegExp(image.replace(".", "\\."), "i").test(l)).length;
  } catch {
    return 0;
  }
};
const launcherAlive = () => countProcesses("claude-launcher.exe") > 0;
// T1786 attempt 2: only the pid this probe started (`probe-guard.mjs`).
const killLauncher = () => stopStarted();

async function main() {
  // T1786 attempt 2: never run beside a launcher this probe did not start.
  refuseIfLauncherLive("lifecycle-probe");
  if (!existsSync(EXE)) {
    console.error(`no exe at ${EXE} — build first (cargo tauri build)`);
    process.exit(1);
  }
  if (launcherAlive()) {
    // Refusing rather than killing: the running instance may hold the user's live sessions, and
    // tauri-plugin-single-instance would hand our argv to it anyway (KNOWN_ISSUES s797).
    console.error("a launcher instance is already running — aborting (will not touch it)");
    process.exit(1);
  }

  // Baseline BEFORE we spawn anything, so the developer's own claude sessions don't fail check 3.
  const claudeBaseline = countProcesses("claude.exe");
  say(`claude.exe baseline before spawn: ${claudeBaseline}`);

  const child = spawn(EXE, [], {
    windowsHide: backgroundWindowHide(),
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      ...backgroundWindowEnv(),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT} --disable-backgrounding-occluded-windows --disable-renderer-backgrounding`,
      WEBVIEW2_USER_DATA_FOLDER: join(process.env.TEMP || ".", `wv2-launcher-lifecycle-${PORT}`),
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
    killLauncher();
    process.exit(1);
  }
  const page = browser.contexts()[0].pages()[0];

  // ── check 1: collect ACL denials for the whole run ──────────────────────────────────────────
  // A denial arrives as a rejected promise whose message reads "<ns>|<cmd> not allowed by ACL".
  // Unhandled, it surfaces as a console error or a pageerror; both are captured.
  const aclDenials = [];
  const noteIfAcl = (text) => {
    if (/not allowed by ACL|not allowed\. Command not found/i.test(text)) aclDenials.push(text);
  };
  page.on("console", (msg) => {
    const t = `console.${msg.type()}: ${msg.text()}`;
    say(t);
    noteIfAcl(msg.text());
  });
  page.on("pageerror", (err) => {
    say(`PAGEERROR: ${err.message}`);
    noteIfAcl(err.message);
  });

  try {
    await page.waitForFunction(
      (a) => Boolean(document.querySelector(`button[title='Open new session ${a}']`)),
      AGENT,
      { timeout: 30_000 },
    );
    say("UI up — spawning one session so the close guard arms (live>0)");
    await page.evaluate(
      (a) => document.querySelector(`button[title='Open new session ${a}']`).click(),
      AGENT,
    );
    await page.waitForFunction(() => Boolean(document.querySelector(".lc-pane")), null, {
      timeout: 30_000,
    });
    // Give claude time to actually start under the PTY — an orphan check against a child that was
    // never born proves nothing.
    await sleep(8000);
    const claudeAfterSpawn = countProcesses("claude.exe");
    say(`claude.exe after spawn: ${claudeAfterSpawn}`);
    check(
      "the spawn actually started a claude child (otherwise the orphan check is vacuous)",
      claudeAfterSpawn > claudeBaseline,
      `${claudeBaseline} → ${claudeAfterSpawn}`,
    );

    // ── check 2: the window must close ────────────────────────────────────────────────────────
    say("sending WM_CLOSE #1 (expect the confirm modal — a live session is running)");
    wmClose();
    await sleep(1500);
    const modal = await page
      .evaluate(() => Boolean(document.querySelector("[data-testid='confirm-host']")))
      .catch(() => false);
    check("WM_CLOSE #1 shows the confirm modal instead of silently swallowing the close", modal);
    check("WM_CLOSE #1 does NOT kill a session that is still being confirmed", launcherAlive());

    say("sending WM_CLOSE #2 (insisting — the guard promises an unconditional destroy)");
    wmClose();
    await sleep(3000);
    const aliveAfterSecond = launcherAlive();
    check(
      "a second WM_CLOSE always closes the window (s813: it did not, and the app was unclosable)",
      !aliveAfterSecond,
    );
    if (aliveAfterSecond) killLauncher();

    // ── check 3: no orphaned claude child ─────────────────────────────────────────────────────
    // The launcher is gone; every claude it spawned must be gone with it. Poll rather than sleep
    // once — process teardown is not instantaneous and a flaky gate gets ignored.
    let claudeAfterClose = countProcesses("claude.exe");
    for (let i = 0; i < 10 && claudeAfterClose > claudeBaseline; i++) {
      await sleep(1000);
      claudeAfterClose = countProcesses("claude.exe");
    }
    say(`claude.exe after close: ${claudeAfterClose} (baseline ${claudeBaseline})`);
    check(
      "closing the launcher leaves NO orphaned claude process (it would hold its checkout forever)",
      claudeAfterClose <= claudeBaseline,
      `${claudeAfterClose} alive vs baseline ${claudeBaseline}`,
    );

    // ── check 1, verdict ──────────────────────────────────────────────────────────────────────
    check(
      "no Tauri call was denied by the ACL during the whole run",
      aclDenials.length === 0,
      aclDenials.join(" | "),
    );
  } catch (e) {
    check("no unexpected error", false, String(e).split("\n")[0]);
  } finally {
    killLauncher();
  }

  console.log(failures === 0 ? "\nPASS — lifecycle clean" : `\nFAIL — ${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  killLauncher();
  process.exit(1);
});
