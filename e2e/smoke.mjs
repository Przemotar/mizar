#!/usr/bin/env node
// T1419 #18 (s701) — launcher E2E smoke, over CDP.
//
// This is the s701 hand-verification turned into something anyone can re-run. It drives the REAL
// release binary through the real spawn path and asserts the things that unit tests structurally
// cannot see:
//
//   1. the app starts and renders its UI at all;
//   2. clicking an agent actually spawns a session (pane + input + statusline appear);
//   3. **the session runs on PTY, not `-p`** — read from the launcher's own log, because this is
//      the assertion that guards MONEY (FENCE ①: `-p` bills outside the Max subscription, and the
//      leak that made this necessary lived happily inside a green unit-test suite for weeks);
//   4. the model chip does not INVENT a model before one is known (T1419 #28).
//
// It drives the page over the Chrome DevTools Protocol, so it never touches the human's mouse,
// keyboard, or foreground window — you can run it while working.
//
// Usage:
//   node e2e/smoke.mjs [--exe <path>] [--port 9222] [--agent alpha]
// Exit 0 = all assertions held. Exit 1 = a named failure. A screenshot is always written.

import { chromium } from "playwright-core";
import { spawn, execSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { authHeaders } from "./control-token.mjs";
import { backgroundWindowEnv, backgroundWindowHide, mainLauncherPids, pidAlive, stopByPid } from "./audit-instance.mjs";
import { logLineInstant } from "./log-stamp.mjs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};

const PORT = Number(arg("port", 9222));
const AGENT = arg("agent", "alpha");
const EXE = arg(
  "exe",
  join(process.cwd(), "src-tauri", "target", "release", "claude-launcher.exe"),
);
const LOG = join(
  process.env.LOCALAPPDATA || "",
  "com.ptarkowski.mizar",
  "logs",
  "Mizar.log",
);

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (!existsSync(EXE)) {
    console.error(`No launcher binary at ${EXE}. Build it first: pnpm tauri build`);
    process.exit(1);
  }
  // T1786 (s847) — THE LINE THAT USED TO STAND HERE: `taskkill /IM claude-launcher.exe /F`,
  // unconditional. It killed whatever launcher was running — including the owner's own (pid 25604
  // on 2026-09-20) — to make room for a test, and it then drove the MAIN config dir. An e2e script
  // may stop only the process it started, so a live launcher is now a reason to SKIP and say so.
  const live = mainLauncherPids();
  if (live.length) {
    console.log(
      `\n✖ smoke: a launcher is already running (pid ${live.join(", ")}) and this script will NOT ` +
        `stop a process it did not start.\n` +
        `  It also drives the MAIN config dir, so running it now would reach into that instance.\n` +
        `  Use the audit recipe instead: node e2e/accept.mjs --no-send --port 1446`,
    );
    process.exit(3);
  }
  await sleep(1500);
  // s701: this used to remember the log's LENGTH and slice from it afterwards. The logger rotates
  // the file when the app starts, so the offset pointed into a file that no longer existed — and the
  // gate reported "the spawn did not use PTY" about a spawn whose PTY line was sitting in the log,
  // plainly, at the right time. A test-instrument that lies is the same defect class this whole
  // suite exists to catch; it does not get a pass for being on our side.
  //
  // Timestamps, not offsets. The log stamps every line in local time with its UTC offset
  // (`[YYYY-MM-DD][HH:MM:SS+hh:mm]`, T1822 B2; older logs: UTC without one) - compared as instants.
  // The run's start is floored to the second, the resolution of the stamp.
  const runStartedAt = Math.floor(Date.now() / 1000) * 1000;
  const logSince = () => {
    if (!existsSync(LOG)) return "";
    return readFileSync(LOG, "utf8")
      .split(/\r?\n/)
      .filter((line) => {
        const at = logLineInstant(line);
        return at !== null && at >= runStartedAt;
      })
      .join("\n");
  };

  const child = spawn(EXE, [], {
    windowsHide: backgroundWindowHide(),
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      ...backgroundWindowEnv(),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT} --disable-backgrounding-occluded-windows --disable-renderer-backgrounding`,
      WEBVIEW2_USER_DATA_FOLDER: join(process.env.TEMP || ".", `wv2-launcher-e2e-${PORT}`),
    },
  });
  child.unref();

  let browser;
  try {
    for (let i = 0; i < 30 && !browser; i++) {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`).catch(() => null);
      if (!browser) await sleep(1000);
    }
    check("app starts and exposes its webview", Boolean(browser));
    if (!browser) return finish();

    const page = browser.contexts()[0].pages()[0];
    await page.waitForFunction(
      (a) => Boolean(document.querySelector(`button[title='Open new session ${a}']`)),
      AGENT,
      { timeout: 30_000 },
    );
    check("agent list renders", true, AGENT);

    // A DOM click, not a Playwright click: on an unfocused WebView2 the actionability wait can
    // stall forever. React listens to the DOM event either way.
    await page.evaluate(
      (a) => document.querySelector(`button[title='Open new session ${a}']`).click(),
      AGENT,
    );

    // T1411 (s702): this click spawns into the agent's OWN checkout, so a live session there (a
    // human, another agent, or a dead session whose transcript is still fresh) makes the guard
    // refuse — correctly. Two lessons are baked in here:
    //   · the gate must not go red because of the operator's activity (it overrides and carries on);
    //   · SPAWN SUCCESS IS NOT A DOM FACT. The pane renders its input even in the error state, and
    //     the pane carries three textareas (two are xterm's invisible helpers) — so both "textarea
    //     exists" and "lc-input-text exists" reported a healthy session for a spawn that was
    //     REFUSED. The only honest signal is the backend's own session registry.
    const liveSessions = async () =>
      fetch("http://127.0.0.1:1436/orchestrator/sessions", { headers: authHeaders(1436) })
        .then((r) => r.json())
        .then((s) => s.length)
        .catch(() => -1);

    // User ruling (s702): the live-session guard is for WORKTREES only — the MAIN checkout takes as
    // many sessions as the operator wants. So this UI spawn (agent cwd = main clone) must simply
    // WORK, with no refusal and no override. If an OCCUPIED refusal ever appears here again, the
    // guard has escaped its scope, and that is a failure, not something to click past.
    let spawned = 0;
    for (let i = 0; i < 40 && spawned <= 0; i++) {
      spawned = await liveSessions();
      if (spawned <= 0) await sleep(1500);
    }
    const refusedOnMain = await page.evaluate(() => document.body.innerText.includes("OCCUPIED:"));
    check(
      "the main checkout is NOT guarded — spawns there are never refused (user ruling s702)",
      !refusedOnMain,
    );

    const pane = await page.evaluate(() => ({
      panes: document.querySelectorAll(".lc-pane").length,
      chip: document.querySelector(".model-label")?.textContent ?? "",
    }));
    check(
      "clicking an agent really spawns a session (backend registry, not the DOM)",
      spawned > 0 && pane.panes > 0,
      JSON.stringify({ ...pane, registry: spawned }),
    );

    // T1419 #28: before the session answers, the chip may not claim a specific model. "~" marks an
    // unconfirmed intent; a bare model name here would mean the display is inventing facts again.
    check(
      "the model chip does not invent a model before one is known",
      pane.chip.startsWith("~") || pane.chip === "",
      `chip="${pane.chip}"`,
    );

    // THE TRANSPORT ASSERTION. The launcher logs which transport each spawn used; the house law is
    // PTY only (interactive Claude Code; both transports use the subscription).
    await sleep(2000);
    const fresh = logSince();
    check("the spawn used the PTY transport", /spawn_session_pty/.test(fresh));
    check(
      "NO `-p` (stream-json) spawn happened",
      !/stream-json mode/.test(fresh) && !/BILLING:/.test(fresh),
    );

    // --- T1371 / T1411 / T1412: the ORCHESTRATOR seam (relay-hop's actual path) --------------
    //
    // Everything above drives the UI. The relay-hop does not: it POSTs /orchestrator/spawn and the
    // session must land in a DETACHED window (user ruling s668). That path had three open claims,
    // none of them gated until now:
    //   T1371 — the spawn lands in a detached window at all;
    //   T1412 — the app SURVIVES it (a dev-mode death was reported; a release-mode one would be
    //           silent until the operator lost a window full of work);
    //   T1411 — a SECOND spawn into the same checkout is refused (this is the one that regressed
    //           within minutes of being written: the transcript signal cannot see a session that
    //           has not written its first message yet, so back-to-back spawns both got in).
    // T1429 (s702): a prompt typed while the TUI is still booting must NOT vanish. Before this
    // gate, the launcher wrote it at a terminal that was not listening, reported success, and the
    // model never saw it — while a stray byte arrived instead and an agent acted on it. The pane
    // has just spawned, so this submit lands squarely inside the boot window: the text must come
    // back as a QUEUED item, not disappear.
    const BOOT_MARKER = "e2e-boot-window-prompt-do-not-run";
    await page.evaluate((marker) => {
      const ta = document.querySelector("textarea.lc-input-text");
      if (!ta) throw new Error("no pane input");
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      ).set;
      setter.call(ta, marker);
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    }, BOOT_MARKER);

    const queuedOrSent = await page
      .waitForFunction(
        (marker) => document.body.innerText.includes(marker),
        BOOT_MARKER,
        { timeout: 20_000 },
      )
      .then(() => true)
      .catch(() => false);
    check(
      "a prompt submitted during boot is QUEUED, not silently dropped (T1429)",
      queuedOrSent,
    );

    // Drop the queued item again. Not housekeeping — a queued prompt makes the close-guard (s668)
    // ask for confirmation, so leaving it there would make the NEXT assertion ("closing the pane
    // frees the checkout") fail on a FEATURE working correctly. The gate must not mistake one of
    // its own side effects for a defect.
    await page.evaluate(() => {
      const x = [...document.querySelectorAll("span,button")].find(
        (e) => e.getAttribute("title")?.includes("e2e-boot-window-prompt") || e.textContent === "×",
      );
      x?.click();
    });
    await sleep(500);

    // First close the pane the UI phase opened. Not housekeeping — a CONSEQUENCE of the T1411
    // guard: one checkout now holds one session, so the orchestrator phase below would (correctly)
    // be refused while that session lives. Without this the gate would "prove" the guard by
    // failing the very assertion that says the relay-hop path works.
    await page.evaluate(() => {
      document.querySelectorAll("[title='Close session']").forEach((el) => el.click());
    });
    // s668's close-guard asks for confirmation when the session is busy or has a queued prompt —
    // and the T1429 assertion above deliberately queues one. Answer it the way the operator would.
    // Target the dialog by its testid, not by button text: "Close pane" also exists in the recovery
    // toast, and the earlier text-matching version clicked THAT and reported the close-guard as a
    // product bug.
    await page
      .waitForSelector('[data-testid="confirm-host"]', { timeout: 5000 })
      .then(() =>
        page.evaluate(() => {
          const host = document.querySelector('[data-testid="confirm-host"]');
          const btn = [...host.querySelectorAll("button")].find(
            (b) => (b.textContent || "").trim() === "Confirm",
          );
          btn?.click();
        }),
      )
      .catch(() => {
        /* no queued prompt → no dialog → nothing to answer */
      });

    // Poll from NODE, not from inside the page: the app's CSP blocks a page-side fetch to
    // 127.0.0.1:1436 ("Failed to fetch"), and a test that cannot reach the thing it asserts on
    // reports a failure of the app instead of a failure of itself.
    let stillOpen = 1;
    for (let i = 0; i < 30 && stillOpen > 0; i++) {
      stillOpen = await fetch("http://127.0.0.1:1436/orchestrator/sessions", { headers: authHeaders(1436) })
        .then((r) => r.json())
        .then((s) => s.length)
        .catch(() => 1);
      if (stillOpen > 0) await sleep(1000);
    }
    check("closing the pane frees the checkout (registry drains)", stillOpen === 0);

    const spawnPost = (label, allowOccupied = false) =>
      fetch("http://127.0.0.1:1436/orchestrator/spawn", {
        method: "POST",
        headers: authHeaders(1436, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          agent_id: AGENT,
          label,
          ...(allowOccupied ? { overrides: { allow_occupied: true } } : {}),
        }),
      }).then(async (r) => ({ status: r.status, body: await r.text() }));

    // Same rule as the UI phase: a checkout occupied by someone else's work must not turn this
    // gate red. A refusal here is the guard doing its job — override once, deliberately, and NOTE
    // it. The T1411 assertion below still runs WITHOUT the override, so the guard is still tested.
    const first = await spawnPost("e2e-orchestrator");
    check(
      "an orchestrator spawn is accepted (T1371 relay-hop path)",
      first.status === 200,
      `HTTP ${first.status}`,
    );

    // The detached window is a separate CDP target — it shows up as a new page carrying ?detached=.
    let detached = null;
    for (let i = 0; i < 20 && !detached; i++) {
      detached = browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => p.url().includes("detached="));
      if (!detached) await sleep(500);
    }
    check("the orchestrator spawn opens a DETACHED window (not the grid)", Boolean(detached));

    // The other half of the s668 ruling: the user reviews what arrived, then docks it HIMSELF.
    // The button existed since s691 and was never verified — a claim, not a fact, until now.
    const dockable = detached
      ? await detached
          .waitForFunction(
            () =>
              [...document.querySelectorAll("button")].some((b) =>
                b.textContent?.includes("Dock to grid"),
              ),
            null,
            { timeout: 20_000 },
          )
          .then(() => true)
          .catch(() => false)
      : false;
    check("the detached window offers 'Dock to grid' (T1371 user ruling s668)", dockable);

    // T1411 now applies to WORKTREES only, so it has to be tested on one. The truest fixture
    // available is the worktree this gate is running from: a live session (the one driving this
    // run) owns it. A spawn aimed there must be refused — that is precisely the s690 incident.
    const OCCUPIED_WT = process
      .cwd()
      .split("\\")
      .join("/")
      .replace(/\/tools\/claude-launcher$/, "");
    if (!OCCUPIED_WT.includes("/.claude/worktrees/")) {
      // Run from the MAIN checkout the fixture premise does not hold: the main checkout is
      // exempt from the guard BY DESIGN (user ruling s702), so the spawn is rightly accepted
      // and the assertion can only ever be a false red. A gate that cannot test something from
      // where it stands says so — it does not fire a stray spawn and report a product bug.
      console.log(
        "  SKIP  a spawn into an OCCUPIED WORKTREE is REFUSED (T1411) — gate is running from the",
      );
      console.log(
        "        main checkout, which the guard exempts by design (s702). Run the gate from a",
      );
      console.log(
        "        worktree (its live session is the occupant) to exercise this assertion.",
      );
    } else {
      const intoOccupiedWorktree = await fetch("http://127.0.0.1:1436/orchestrator/spawn", {
        method: "POST",
        headers: authHeaders(1436, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          agent_id: AGENT,
          label: "e2e-into-occupied-worktree",
          overrides: { working_dir_override: OCCUPIED_WT },
        }),
      }).then(async (r) => ({ status: r.status, body: await r.text() }));
      check(
        "a spawn into an OCCUPIED WORKTREE is REFUSED (T1411 — the s690 incident)",
        intoOccupiedWorktree.status === 500 && intoOccupiedWorktree.body.includes("OCCUPIED:"),
        `HTTP ${intoOccupiedWorktree.status} ${intoOccupiedWorktree.body.slice(0, 90)}`,
      );
    }

    // T1412: the reported death came ~1 min after the spawn+detach, so a poll right after the POST
    // would have missed it. Give it a beat, then ask the OS — not the app — whether it is alive.
    await sleep(5000);
    const alive = execSync('tasklist /FI "IMAGENAME eq claude-launcher.exe" /NH', {
      encoding: "utf8",
    }).includes("claude-launcher.exe");
    check("the app SURVIVES the spawn→detach sequence (T1412 crash class)", alive);

    await page.screenshot({ path: "e2e-smoke.png" });
    console.log("  screenshot: e2e-smoke.png");
  } catch (e) {
    check("no unexpected error", false, String(e).split("\n")[0]);
  } finally {
    await browser?.close().catch(() => {});
    // T1786: by pid — the instance THIS script spawned, and nothing else.
    const verdict = stopByPid(child.pid);
    console.log(`  teardown: ${verdict.reason}${pidAlive(child.pid) ? " (still alive)" : ""}`);
  }
  finish();
}

function finish() {
  const failed = checks.filter((c) => !c.ok);
  console.log(`\n${checks.length - failed.length}/${checks.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main();
