#!/usr/bin/env node
// s813 — scroll-physics probe. Two user-reported classes that unit tests structurally cannot see
// (jsdom has no layout engine, so no heights, no scrollTop dynamics):
//
//   A. UPWARD DRIFT: scroll up, stop — the view keeps drifting further up on its own while the
//      virtualizer re-measures the overscan burst (reported twice, two candidate fixes shipped).
//   B. (covered by manual dogfood / future probe) resume landing short of the conversation end.
//
// Method: real exe over CDP, one spawned session, then a LONG conversation built through the
// launcher's own seams — renders through the REAL virtualized path with zero model turns.
// Wheel-up via CDP input (goes to the page, never the OS), then the RENDERED position of a marker
// element sampled every 100ms for 3s after the wheel stops. PASS = position stable.
//
// v4 (T1714, s829) — THE FIXTURE NOW CONTAINS ASSISTANT MESSAGES. Until now it was built purely
// from `lc-local-user-msg`, i.e. user bubbles: no assistant text, so the tall assistant blocks never
// ran; no tool_use/tool_result, so no ActionGroup or ToolActionRow ever existed. Those components
// are the tall, late-measuring, self-resizing ones — precisely the height churn the drift class
// comes from. A fixture that cannot contain the thing under test is not a fixture, and this one
// had been passing while the owner kept seeing the bug.
//
// The assistant half goes in through `lc-probe-stream-line` (StreamView, s829): a raw stream-json
// line pushed down the SAME `parseStreamLine` -> `handleEvent` path the real transport uses, so
// nothing here is a parallel render. It is gated on `window.__LC_E2E__`, set below over CDP.
//
// v4 also STOPS INJECTING during the drift watch. The old version appended a message every 250 ms,
// which changes the item COUNT — and a count change is exactly what disables the virtualizer's
// height-compensation path being measured. The watch now mutates the height of items ALREADY
// rendered above the viewport, which is what a late-measuring assistant block does in real life.
//
// Transport: PTY is the launcher's default since s668 (`defaultTransport()` returns "pty"), so a
// freshly opened pane is already the transport under test; the probe asserts the assistant text
// actually landed rather than setting a store field from outside.
//
// Usage: node e2e/scroll-probe.mjs [--exe <path>] [--port 9224] [--agent alpha]

import { chromium } from "playwright-core";
import { spawn, execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { authHeaders } from "./control-token.mjs";
import { refuseIfLauncherLive, rememberStartedPid, stopStarted } from "./probe-guard.mjs";
import { backgroundWindowEnv, backgroundWindowHide } from "./audit-instance.mjs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const PORT = Number(arg("port", 9224));
const AGENT = arg("agent", "alpha");
const EXE = arg("exe", join(process.cwd(), "src-tauri", "target", "release", "claude-launcher.exe"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (m) => console.log(`[scroll-probe] ${m}`);

const processAlive = () => {
  try {
    const out = execSync(`tasklist /FI "IMAGENAME eq claude-launcher.exe"`, { encoding: "utf8" });
    return /claude-launcher/i.test(out);
  } catch {
    return false;
  }
};
// T1786 attempt 2: only the pid this probe started (`probe-guard.mjs`).
const cleanup = () => stopStarted();

async function main() {
  // T1786 attempt 2: never run beside a launcher this probe did not start.
  refuseIfLauncherLive("scroll-probe");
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
      WEBVIEW2_USER_DATA_FOLDER: join(process.env.TEMP || ".", `wv2-launcher-scrollprobe-${PORT}`),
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
    cleanup();
    process.exit(1);
  }
  const page = browser.contexts()[0].pages()[0];
  page.on("pageerror", (err) => say(`PAGEERROR: ${err.message}`));

  await page.waitForFunction(
    (a) => Boolean(document.querySelector(`button[title='Open new session ${a}']`)),
    AGENT,
    { timeout: 30_000 },
  );
  await page.evaluate(
    (a) => document.querySelector(`button[title='Open new session ${a}']`).click(),
    AGENT,
  );
  await page.waitForFunction(() => Boolean(document.querySelector(".lc-pane")), null, {
    timeout: 30_000,
  });
  // The optimistic-bubble event is keyed by session id — the backend registry is the honest source.
  let sessionId = null;
  for (let i = 0; i < 20 && !sessionId; i++) {
    sessionId = await fetch("http://127.0.0.1:1436/orchestrator/sessions", { headers: authHeaders(1436) })
      .then((r) => r.json())
      .then((s) => s[0]?.session_id ?? null)
      .catch(() => null);
    if (!sessionId) await sleep(500);
  }
  if (!sessionId) {
    console.error("no session id from the orchestrator endpoint");
    cleanup();
    process.exit(1);
  }
  say(`session ${sessionId.slice(0, 8)} — building a long synthetic conversation`);

  // Arm the e2e seam. StreamView refuses `lc-probe-stream-line` without this, so nothing a user
  // can do reaches the reducer through it.
  await page.evaluate(() => {
    window.__LC_E2E__ = true;
  });

  // s813 v2 fixture: FEW but HUGE messages — the user's real transcripts are ~50 messages of
  // multi-screen markdown (long prose, big code fences, lists, tables). That shape maximizes the
  // per-item height-estimate error, which is the precondition of the render-drift class; the first
  // fixture (160 short bubbles) measured 0px drift while the user kept seeing it on real content.
  await page.evaluate((sid) => {
    const para =
      "This is a synthetic scroll-probe message, deliberately very long, because real answers in these sessions run for several screens of prose with headings, lists and code. ";
    const line = (obj) =>
      window.dispatchEvent(
        new CustomEvent("lc-probe-stream-line", {
          detail: { sessionId: sid, line: JSON.stringify(obj) },
        }),
      );

    const body = (i, s) => {
      const sections = [`## Section ${s} of message ${i}\n\n${para.repeat(4 + ((i + s) % 6))}`];
      if ((i + s) % 2 === 0) {
        sections.push("```ts\n" + `const linia${s} = ${s};\n`.repeat(8 + ((i + s) % 30)) + "```");
      }
      if ((i + s) % 3 === 0) {
        sections.push("| column A | column B |\n|---|---|\n" + "| value | value |\n".repeat(4));
      }
      sections.push("- first bullet\n- second bullet\n- third bullet with a longer text that wraps");
      return sections.join("\n\n");
    };

    for (let i = 0; i < 25; i++) {
      // 1. the human turn — still the optimistic-bubble seam, which is how it really arrives.
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", {
          detail: { sessionId: sid, text: `#${i} question\n\n${body(i, 0)}` },
        }),
      );

      // 2. the ASSISTANT turn, through the real reducer path. Multi-section prose, so the
      //    block has content to grow through and re-measures as it does.
      const text = [body(i, 1), body(i, 2)].join("\n\n");
      line({
        type: "assistant",
        message: { role: "assistant", content: [{ type: "text", text }] },
      });

      // 3. a TOOL CALL and its result, so ActionGroup / ToolActionRow exist in the list. These
      //    are the collapsible, late-sizing rows the fixture had never once contained.
      const toolId = `toolu_probe_${i}`;
      line({
        type: "assistant",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: toolId,
              name: i % 2 === 0 ? "Read" : "Bash",
              input:
                i % 2 === 0
                  ? { file_path: `/tmp/scroll-probe/file-${i}.ts` }
                  : { command: `echo "probe ${i}"`, description: "a synthetic probe command" },
            },
          ],
        },
      });
      line({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: toolId,
              content: `tool result ${i}\n` + `a result line of a reasonable length\n`.repeat(12 + (i % 20)),
            },
          ],
        },
      });
    }
  }, sessionId);
  await sleep(3500); // let the list render and settle

  // The v4 point: the fixture must actually CONTAIN assistant content, or the probe is blind again
  // in a way nobody notices. Assert it before measuring anything.
  const fixture = await page.evaluate(() => ({
    assistant: document.querySelectorAll(".lc-assistant-text, .lc-msg-assistant").length,
    actions: document.querySelectorAll(".lc-action-row, .lc-action-group, .lc-tool-widget").length,
    items: document.querySelectorAll("[data-index]").length,
  }));
  say(`fixture: ${fixture.items} list items · ${fixture.assistant} assistant blocks · ${fixture.actions} action rows`);
  if (fixture.assistant === 0) {
    console.error(
      "FAIL(setup): no assistant blocks rendered — the e2e seam did not reach the reducer " +
        "(window.__LC_E2E__ not honoured, or the stream shape drifted). This is the v3 blindness.",
    );
    cleanup();
    process.exit(1);
  }

  const scrollState = () =>
    page.evaluate(() => {
      const el = document.querySelector(".lc-stream-view");
      return el ? { top: Math.round(el.scrollTop), height: el.scrollHeight } : null;
    });

  const before = await scrollState();
  say(`rendered: scrollHeight=${before?.height}, at=${before?.top}`);
  if (!before || before.height < 5000) {
    console.error("FAIL(setup): conversation did not render tall enough to scroll-test");
    cleanup();
    process.exit(1);
  }

  // Wheel-up burst over the transcript (CDP input → the page, not the OS cursor).
  const box = await page.evaluate(() => {
    const el = document.querySelector(".lc-stream-view");
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.move(box.x, box.y);
  for (let i = 0; i < 12; i++) {
    await page.mouse.wheel(0, -600);
    await sleep(60);
  }
  const stopAt = Date.now();
  say("wheel stopped — sampling RENDERED position for 3s");

  // s813 v2 (user-caught: the first version sampled scrollTop and PASSed while the SCREEN visibly
  // moved): scrollTop is the wrong metric — when items above the viewport re-measure, the content
  // slides UNDER an unchanged scrollTop. The honest metric is the on-screen position of a concrete
  // element the user is looking at: grab the element at the viewport center and track its
  // boundingClientRect().top. A detached marker (virtualizer remounted it) is itself a finding.
  await sleep(250); // let our own wheel burst finish before anchoring the marker
  const markerHandle = await page.evaluateHandle(
    ({ x, y }) => {
      const raw = document.elementFromPoint(x, y);
      // climb to the virtual list item wrapper so the marker survives inner re-renders
      let el = raw;
      while (el && el.parentElement && !el.hasAttribute("data-index")) el = el.parentElement;
      return el ?? raw;
    },
    { x: box.x, y: box.y },
  );
  const markerInfo = await markerHandle
    .evaluate((el) => ({
      text: (el.textContent ?? "").slice(0, 60),
      top: Math.round(el.getBoundingClientRect().top),
    }))
    .catch(() => null);
  say(`marker: "${markerInfo?.text}" at screen-y=${markerInfo?.top}`);

  const shots = join(process.cwd(), "e2e");
  await page.screenshot({ path: join(shots, "scroll-probe-t0.png") }).catch(() => {});

  // s813 v3 injected a NEW message every 250 ms here, to mimic a live session. T1714 (s829) took
  // that out: appending changes the item COUNT, and a count change is what switches OFF the
  // virtualizer's height-compensation path — the exact path this probe measures. The v3 watch was
  // therefore testing the fallback, not the fix.
  //
  // v4 churns heights IN PLACE instead, which is what a real assistant block does anyway: a code
  // fence finishes highlighting, an action row expands, an image decodes, and an item ABOVE the
  // reader gets taller after it was measured. The rendered position under the reader must hold.
  let grown = 0;
  const injector = setInterval(() => {
    void page
      .evaluate(() => {
        const items = Array.from(document.querySelectorAll("[data-index]"));
        // Only items fully ABOVE the viewport: growing something on screen moves the reader's
        // own content legitimately, which is not the bug.
        const above = items.filter((el) => el.getBoundingClientRect().bottom < 0);
        const victim = above[above.length - 1] ?? above[0];
        if (!victim) return 0;
        const pad = Number(victim.dataset.probeGrown ?? "0") + 24;
        victim.dataset.probeGrown = String(pad);
        victim.style.paddingBottom = `${pad}px`;
        return 1;
      })
      .then((n) => { grown += n ?? 0; })
      .catch(() => {});
  }, 250);

  const samples = [];
  let detached = false;
  while (Date.now() - stopAt < 3000) {
    const s = await scrollState();
    const rectTop = await markerHandle
      .evaluate((el) => (el.isConnected ? Math.round(el.getBoundingClientRect().top) : null))
      .catch(() => null);
    if (rectTop === null) detached = true;
    samples.push({ t: Date.now() - stopAt, scrollTop: s?.top ?? -1, markerY: rectTop });
    await sleep(100);
  }
  clearInterval(injector);
  await page.screenshot({ path: join(shots, "scroll-probe-t3000.png") }).catch(() => {});
  cleanup();

  const settled = samples.filter((s) => s.t >= 300 && s.markerY !== null);
  const firstY = settled[0]?.markerY ?? null;
  const maxRender = firstY === null ? null : Math.max(...settled.map((s) => Math.abs((s.markerY ?? firstY) - firstY)));
  const firstTop = settled[0]?.scrollTop ?? -1;
  const maxScrollTop = Math.max(...settled.map((s) => Math.abs(s.scrollTop - firstTop)));
  say(`trace: ${samples.map((s) => `${s.t}ms y=${s.markerY ?? "GONE"} st=${s.scrollTop}`).join(" | ")}`);
  say(`max RENDER drift (marker screen-y): ${maxRender}px · max scrollTop drift: ${maxScrollTop}px`);
  say(`height churn applied above the viewport during the watch: ${grown} growth steps`);
  if (grown === 0) {
    // Without churn the watch proves nothing: a still list holds still. Say so rather than
    // banking a PASS that measured an idle page.
    console.error("FAIL(setup): no item above the viewport could be grown — the watch was idle, so its PASS would be empty");
    process.exit(1);
  }
  say(`screenshots: e2e/scroll-probe-t0.png vs e2e/scroll-probe-t3000.png`);
  if (detached) {
    console.error("FAIL: marker element was UNMOUNTED mid-watch — virtualizer remount churn (its own finding)");
    process.exit(1);
  }
  if (maxRender === null || maxRender > 8) {
    console.error(`FAIL: rendered content drifted ${maxRender}px after the wheel stopped (the drift the user SEES)`);
    process.exit(1);
  }
  say("PASS: rendered position stable after wheel stop");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  cleanup();
  process.exit(1);
});
