#!/usr/bin/env node
/**
 * render-audit.mjs — UX/visual audit renderer for claude-launcher (s382).
 *
 * Serves the built dist/ over http, injects a mock window.__TAURI_INTERNALS__
 * (so the SPA renders real states without the Tauri backend), drives the app
 * with Playwright and captures screenshots of the key UX states into
 * <launcher>/screenshots/render-audit/ (git-ignored; `--out <dir>` or RENDER_AUDIT_OUT to move it).
 * `--baseline <dir>` additionally compares each shot with the same-named PNG in <dir>, read-only.
 *
 * Run from the launcher folder:  node scripts/render-audit.mjs  (or `pnpm gate`)
 * Requires: dist/ built (`pnpm build`) and a Chromium-family browser —
 *   `--chrome <path>` / `LC_CHROME` reuses the one already on the machine (no download), and with
 *   neither the gate falls back to a Playwright browser that is ALREADY installed, or fails loudly.
 *
 * This file is the runner. The parts live in scripts/gate/: env (paths, flags), browser, server,
 * mock-ipc (the Tauri mock), fixtures + helpers (shared by several areas), harness (one state =
 * `step()`), and states/ (one module per area of states).
 */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { OUT, BASELINE, ONLY, JOBS, STATES_FILE, CHANGED, LAUNCHER, SMOKE, LIST } from "./gate/env.mjs";
import { areasForChange } from "./gate/changed.mjs";
import { browser } from "./gate/browser.mjs";
import { server } from "./gate/server.mjs";
import { log, step, runQueued } from "./gate/harness.mjs";
import { slowestTable } from "./gate/timing.mjs";

// `--self-test`: a gate that cannot fail proves nothing. Plant each failure this gate claims to
// catch (a pageerror, an ErrorBoundary crash, illegible text in the default dark theme) through the
// SAME `step()` pipeline as the real states, next to one clean control, and exit 1 unless every
// planted positive is caught and the control is not.
if (process.argv.includes("--self-test")) {
  const plantedPageError = async (p) => {
    await p.evaluate(() => setTimeout(() => { throw new Error("planted pageerror"); }, 0));
    await p.waitForTimeout(300);
  };
  const plantedCrash = (p) =>
    p.evaluate(() => {
      const h = document.createElement("h1");
      h.textContent = "Render error";
      document.body.prepend(h);
    });
  const plantedLowContrast = (p) =>
    p.evaluate(() => {
      const d = document.createElement("div");
      d.style.cssText = "position:fixed;top:120px;left:120px;z-index:99999;padding:8px;background:#202020;color:#2a2a2a;font-size:12px";
      d.textContent = "planted text that nobody can read";
      document.body.appendChild(d);
    });
  const cases = [
    ["selftest-clean-control", {}, (r) => r.ok === true && !r.darkBad?.length, "clean control stays quiet   "],
    ["selftest-pageerror", { drive: plantedPageError }, (r) => r.ok === false && r.errors?.length > 0, "planted pageerror caught    "],
    ["selftest-errorboundary", { drive: plantedCrash }, (r) => r.ok === false && r.crashed === true, "planted crash caught        "],
    ["selftest-dark-contrast", { drive: plantedLowContrast }, (r) => r.darkBad?.length > 0, "planted dark contrast caught"],
  ];
  for (const [name, opts] of cases) await step(name, opts);
  await runQueued(1);
  await browser.close();
  server.close();
  let allCaught = true;
  for (const [name, , caught, label] of cases) {
    const r = log.find((x) => x.name === name);
    const yes = Boolean(r && caught(r));
    allCaught &&= yes;
    console.log(`self-test: ${label} → ${yes ? "YES" : "NO"}`);
  }
  console.log(
    allCaught
      ? "✓ render-audit self-test: the gate fires on every planted positive and stays quiet on the control"
      : "✗ render-audit self-test: a planted positive went uncaught (or the control fired) — this gate cannot be trusted",
  );
  process.exit(allCaught ? 0 : 1);
}

// The states, one module per area, in the order they have always run. Importing a module queues
// its `step()` calls; `runQueued` runs them.
const STATE_AREAS = [
  "01-core",
  "02-transcript",
  "03-resume-and-banners",
  "04-panels-and-menus",
  "05-report",
  "06-usage-and-live-reply",
  "07-send-and-tray",
  "08-prompts-and-permissions",
  "09-layout-and-context",
  "10-motion-and-dialogs",
  "11-b155-shell",
  "12-panes-and-updates",
  "13-b144-add-project",
  "14-b171-batch2",
  "16-b188-ink",
  "15-b171-batch3",
  "17-b194-caption",
  "18-b193-close-prompt",
  "19-b217-attention",
  "20-b224-pane-drop",
  "21-b183-batch1",
  "22-b183-batch2",
  "23-b183-batch3",
  "24-b183-batch3b",
  "25-b240-top-row-grip",
  "30-b243-peek",
  "31-b244-send-scrolls",
  "31-b467-send-tall",
  "32-b246-images-diff",
  "33-b251-tray",
  "34-b250-startup-dialogs",
  "36-b250-replies",
  "37-b250-tool-rows",
  "38-b250-questions",
  "39-b250-tool-rows-2",
  "41-b250-emoji",
  "42-b257-wrapped-other",
  "43-b258-busy-scroll",
  "44-b259-sweep-wave",
  "45-b261-tall-write",
  "46-b262-slash-skill",
  "47-b276-resume-ctx",
  "47-b2a-batch",
  "48-b270-slash-bundled",
  "49-b282-cross-session",
  "50-b283-final-bg-reply",
  "53-b297-statusline-feed",
  "54-b295-file-drop-over",
  "55-b301-prompt-row",
  "56-b305-cc-notice",
  "57-b312-tool-rows",
  "58-b313-notices",
  "59-b315-usage-card",
  "60-b327-mac-keys",
  "61-b337-resume",
  "62-b348-box-bubble",
  "63-b350-fill-setting",
  "64-b317-done-spinner",
  "65-b342-settings-copy",
  "66-b349-box-agent",
  "67-b352-late-records",
  "68-b374-b376-hook-mcp-wakeup",
  "69-b377-cache-rows",
  "70-b371-mark-unread",
  "71-b369-repo",
  "72-b389-spinner-steady",
  "73-b390-long-reply",
  "74-b392-reveal",
  "75-b391-esc-confirm",
  "76-b399-esc-takes-back",
  "77-b402-command-clamp",
  "78-b403-live-profiling",
  "79-b414-narrow-header-name",
  "80-b416-subagents-fold-sweep",
  "81-b405-group-click",
  "82-b372-bg-command-finished",
  "83-b398-rate-row",
  "83-b453-rate-card",
  "83-b651-owner-names",
  "84-b394-stop-hook-working",
  "85-b415-groups-fold",
  "85-b417-ended-outside",
  "85-b419-local-tools-setting",
  "87-b425-unread-screen",
  "89-b437-activity-line",
  "89-b459-outside-sessions",
  "89-b461-pane-yield",
  "89-b462-watch-pane",
  "89-b460-amounts",
  "89-b463-live-sentence",
  "89-b483-conversation-cleared",
  "89-b481-skill-body-paste",
  "89-b480-composer-types-at-end",
  "89-b485-plugin-prompt",
  "89-b479-subagent-changes-chip",
  "89-b491-live-turn-state",
  "89-b492-monitor-background",
  "89-b493-resumed-history",
  "89-b526-hooks-recap",
  "93-b517-login",
  "88-readme-shots",
  "89-b433-notifications",
  "89-b628-inbox",
  "89-b632-mcp-panel",
  "89-b633-rewind",
  "89-b634-worktree-setup",
  "89-b635-cold-send",
  // B745 / B762 / B763: flows recorded frame by frame (scripts/gate/frames.mjs); they ran only by
  // --states until B763 put them in the gate (their asserts were not part of the verdict)
  "89-b745-transition-frames",
  "89-b762-restore-frames",
  "89-b829-end-stands-still",
  "89-b842-restore-blinks",
  "89-b844-no-blank-frames",
  "89-b810-queue-restore",
  "89-b765-running-background-turn",
  "89-b763-answer-frames",
  "89-b801-spinner-one-line",
  "89-b786-plan",
  "89-b850-mcp-question",
  "89-b856-stale-rows",
  "90-b866-first-minute",
  "90-b870-scroll-keeps",
  "91-c2-wait-list",
  "92-b785-starting",
  "92-b890-held-question",
  "92-b891-unsent-paragraphs",
  "92-b892-new-rows-stand",
  "92-b893-answer-on-its-way",
  "92-b895-question-arrives",
  "93-b904-narrow-and-hover",
  "94-b691-profiler",
  "94-b906-send-while-starting",
  "95-b928-list-and-notices",
  "95-b934-muted-and-one-line",
  "89-b430-changes",
  "89-b395-group-header",
  "40-b250-cards-3",
  "26-b236-copy",
  "27-b236-panes",
  "28-b236-dialogs",
  "29-b236-sidebar",
];
// Owner 2026-10-21 (the quick release suite): the areas every quick release runs whatever changed -
// the shell and a pane's life, sending and the tray, question and permission cards, the scroll on
// send, the startup dialogs.
const SMOKE_AREAS = ["01-core", "07-send-and-tray", "08-prompts-and-permissions", "31-b244-send-scrolls", "34-b250-startup-dialogs", "38-b250-questions"];
const changedAreas = CHANGED ? areasForChange(LAUNCHER, STATE_AREAS, CHANGED) : STATE_AREAS;
// B490 (owner 2026-11-08, pick 6): the README pictures are for publication - the full gate and
// `pnpm readme:shots` render them; the quick release gate leaves them out.
const FULL_ONLY_AREAS = ["88-readme-shots"];
const areasToRun = CHANGED && SMOKE ? STATE_AREAS.filter((a) => (changedAreas.includes(a) || SMOKE_AREAS.includes(a)) && !FULL_ONLY_AREAS.includes(a)) : changedAreas;
if (CHANGED && SMOKE) console.log(`render-audit: QUICK release gate - ${areasToRun.length} area(s): the changed ones + the smoke set`);
if (CHANGED && !areasToRun.length) {
  console.log("render-audit --changed: no area to run for this change");
  process.exit(0);
}
if (STATES_FILE) await import(pathToFileURL(resolve(STATES_FILE)).href);
else for (const area of areasToRun) await import(`./gate/states/${area}.mjs`);
if (LIST) {
  // B277: the names were printed by step(); nothing rendered.
  await browser.close();
  server.close();
  process.exit(0);
}
console.log(`render-audit: running ${JOBS} state(s) at a time (--jobs, 1-4)`);
await runQueued(JOBS);
// B221: where the run's time went
if (log.length > 1) console.log(`\n${slowestTable(log, 20)}`);

await browser.close();
server.close();

// s829 (D5) — the baseline comparison, now opt-in and READ-ONLY. What it can prove: byte-identical
// PNGs from the same encoder are pixel-identical. What it CANNOT prove: how big a difference is, or
// whether it matters — a differing pair is reported as "differs", never as a verdict, and the shots
// are there to look at. It never fails the gate: this is evidence, not a pass/fail instrument.
if (BASELINE) {
  if (!existsSync(BASELINE)) {
    console.log(`\n⚠ baseline: no such directory — ${BASELINE} (nothing compared)`);
  } else {
    const rows = log.map((r) => {
      const mine = join(OUT, r.name + ".png");
      const theirs = join(BASELINE, r.name + ".png");
      if (!existsSync(theirs)) return `  NEW      ${r.name} (no baseline shot)`;
      if (!existsSync(mine)) return `  MISSING  ${r.name} (this run produced no shot)`;
      return readFileSync(mine).equals(readFileSync(theirs))
        ? `  SAME     ${r.name} (byte-identical → pixel-identical)`
        : `  DIFFERS  ${r.name} (bytes differ — open both shots; a byte diff says nothing about magnitude)`;
    });
    console.log(`\nBASELINE ${BASELINE}\n   vs new ${OUT}`);
    for (const row of rows) console.log(row);
  }
}

console.log("\nRESULT_JSON " + JSON.stringify(log));

// s603: fail loudly if any state crashed (ErrorBoundary) or threw a pageerror — a green exit must
// mean "every UX state actually rendered", so a regression can't slip through as ok:true.
const broken = log.filter((r) => r.ok === false);

// s605: both themes are scanned per state. DARK is the launcher's DEFAULT → dark hard-fails BLOCK
// (s605 fixed the default-dark --fg-muted stone-500→400 + white-on-amber avatar → stone-950, so dark
// passes the scan; a dark hard-fail is now a REGRESSION). LIGHT is opt-in → light hard-
// fails WARN (visible, non-blocking): s605 fixed the egregious light offender (the "DEMO" badge, 2.4:1
// every state → theme-aware .demo-badge); the mild opt-in-theme residual (a few status labels 2.5–3.7:1
// in the AUQ modal) is surfaced but not blocking. Promote light→BLOCK once that residual is cleared.
const darkFails = log.filter((r) => r.darkBad && r.darkBad.length);

const lightWarns = log.filter((r) => r.lightBad && r.lightBad.length);

if (lightWarns.length) {
  console.log(`\n⚠ LIGHT-THEME contrast (opt-in theme — WARN, non-blocking):`);
  for (const r of lightWarns) for (const b of r.lightBad) console.log(`  [${r.name} · light] worst ${b.worst}:1 · ${b.lowContrast}/${b.checked} below WCAG · ${(b.examples || []).join(" · ")}`);
}

// R50: the softer light-theme misses (below 4.5:1 but not a hard fail) - listed, so they can be fixed.
const lightSoftWarns = log.filter((r) => r.lightSoft && r.lightSoft.length);

if (lightSoftWarns.length) {
  console.log(`
⚠ LIGHT-THEME text below WCAG AA (4.5:1) - WARN, one line per state:`);
  for (const r of lightSoftWarns) for (const b of r.lightSoft) console.log(`  [${r.name} · light] ${b.lowContrast}/${b.checked} · ${(b.examples || []).join(" · ")}`);
}

if (darkFails.length) {
  console.log(`\n✗ DARK CONTRAST REGRESSION (default theme — WCAG hard-fail):`);
  for (const r of darkFails) for (const b of r.darkBad) console.log(`  [${r.name} · dark] worst ${b.worst}:1 · ${b.lowContrast}/${b.checked} below WCAG · ${(b.examples || []).join(" · ")}`);
}

if (ONLY && log.length === 0) {
  console.log(`\n✗ --only "${ONLY}" matched no state`);
  process.exitCode = 1;
} else if (ONLY) {
  console.log(`\nSUBSET RUN (--only "${ONLY}", ${log.length} state(s)) - a look, not the gate verdict; shots in ${OUT}`);
} else if (CHANGED && SMOKE) {
  console.log(`\nQUICK RELEASE GATE (--changed ${CHANGED} --smoke, ${log.length} state(s)); the full gate runs weekly and before a minor release; shots in ${OUT}`);
} else if (CHANGED) {
  console.log(`\nCHANGED RUN (--changed ${CHANGED}, ${log.length} state(s)) - a look, not the gate verdict; shots in ${OUT}`);
} else if (STATES_FILE) {
  console.log(`\nSTATES FILE RUN (--states ${STATES_FILE}, ${log.length} state(s)) - a look, not the gate verdict; shots in ${OUT}`);
}

if (broken.length || darkFails.length) {
  const parts = [];
  if (broken.length) parts.push(`${broken.length} broken state(s): ${broken.map((b) => b.name).join(", ")}`);
  if (darkFails.length) parts.push(`${darkFails.length} dark contrast regression(s): ${darkFails.map((b) => b.name).join(", ")}`);
  console.log(`\n✗ RENDER-AUDIT FAILED — ${parts.join(" | ")}`);
  process.exitCode = 1;
} else {
  console.log(`\n✓ render-audit: every UX state rendered (no crash, no pageerror, no dark-theme WCAG hard-fail)${lightWarns.length ? ` · ⚠ ${lightWarns.length} light-theme warn(s)` : ""}.`);
}
