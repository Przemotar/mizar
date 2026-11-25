#!/usr/bin/env node
// s842 batch 10 — the end-to-end probe for a MULTI-QUESTION AskUserQuestion answered entirely from
// the launcher card.
//
// What it exists to settle: batch 8 got both answers into the CLI but had to press the CLI's own
// "Submit answers" row in a terminal, because the review screen reached the launcher's hidden
// emulator smeared. "The operator still needs a terminal" is the whole defect the owner reported
// ("these hangs are a tragic bug"), so the verdict this probe prints is not "the card looked
// right" — it is the tool_result in Claude Code's OWN transcript carrying BOTH answers, with no
// terminal used.
//
//   node e2e/auq-submit-probe.mjs --dir <project dir> [--port 1446] [--dump <dir>] [--no-send]
//                                 [--label <window>]
//
// `--label` drives a DETACHED window instead of the main one (its label comes from `/ui/health`).
// That is the pane worth testing after s842 batch 10: a detached window mounts onto an ALREADY
// RUNNING session, which is exactly the case whose parser buffer used to start blank.
//
// Preconditions (each reported as a SKIP with its reason, never as a pass):
//   · an AUDIT launcher running with --audit-driver on `--port` (never the owner's instance);
//   · a live PTY session in it whose composer is reachable;
//   · `--dir` = that session's project directory, so the transcript can be read back.
//
// Exit codes match the rest of e2e/: 0 everything that ran passed · 1 something failed · 3 nothing
// could run.

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { ccProjectSlug } from "./cc-project-slug.mjs";
import { homedir } from "node:os";
import { join } from "node:path";
import { UiDriver } from "./ui-driver-client.mjs";
import { authHeaders } from "./control-token.mjs";
import { auditStateDir } from "./audit-instance.mjs";

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const value = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const PORT = Number(value("port", "1446"));
const PROJECT_DIR = value("dir", null);
const DUMP_DIR = value("dump", join(homedir(), ".claude-launcher", "auq-probe"));
// B340: the audit twin writes its captures into its own state folder.
const CAPTURES = join(auditStateDir(), "captures");

// One turn, two questions, fixed option labels — the owner's shape (obs 25), and neutral content so
// the captured screen can ship as a test fixture (build.md 22).
const PROMPT =
  "Call the AskUserQuestion tool exactly once with TWO questions. " +
  'Question 1 header "Pick a fruit", options Apple, Banana, Cherry. ' +
  'Question 2 header "Pick a colour", options Red, Green, Blue. ' +
  "Write no other text and call no other tool.";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = [];
let failed = false;

function row(kind, name, detail) {
  rows.push({ kind, name, detail });
  if (kind === "FAIL") failed = true;
  console.log(`${kind}  ${name}${detail ? ` — ${detail}` : ""}`);
}
function die(reason) {
  console.log(`\n✖ auq-submit: nothing could run — ${reason}`);
  process.exit(3);
}

const LABEL = value("label", null);
const drv = new UiDriver(PORT, LABEL);
const health = await drv.health();
if (!health.armed) die(health.reason);
if (!PROJECT_DIR) die("--dir is required (the session's project directory, to read the transcript)");

// The session under test: the newest one the app reports.
// Every mutating orchestrator route needs the per-launch token; the session list does too
// (it names the owner's working directories).
const listRes = await fetch(`http://127.0.0.1:${PORT}/orchestrator/sessions`, { headers: authHeaders(PORT) });
const sessions = await listRes.json().catch(() => []);
const session = Array.isArray(sessions) && sessions.length ? sessions[sessions.length - 1] : null;
if (!session) die("no live session in the audit instance — spawn one first");
const sid = session.session_id;

mkdirSync(DUMP_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");

/** The hidden emulator's screen, through the app's own capture path (Ctrl+Shift+B). */
async function captureScreen(tag) {
  const before = newestCapture();
  // B493 review: the UI driver's key is a synthetic (untrusted) DOM event, so this capture shows no
  // "Buffer saved" toast in the pane it probes (use-pane-diagnostics `captureRequest`).
  await drv.key("B", ["ctrl", "shift"], "body");
  for (let i = 0; i < 30; i++) {
    await sleep(200);
    const now = newestCapture();
    if (now && now !== before) {
      const text = readFileSync(now, "utf8");
      const out = join(DUMP_DIR, `${stamp}-${tag}-emulator.txt`);
      writeFileSync(out, text);
      return { path: out, text };
    }
  }
  return { path: null, text: "" };
}
function newestCapture() {
  if (!existsSync(CAPTURES)) return null;
  const files = readdirSync(CAPTURES)
    .filter((f) => f.endsWith(".txt") && f !== "latest.txt")
    .map((f) => join(CAPTURES, f));
  if (!files.length) return null;
  return files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
}

/** What the CARD shows: the header/tab text plus every option row it offers. */
async function readCard() {
  const card = await drv.query("[data-testid=pty-auq-card]");
  if (!card.matches) return null;
  const tabs = await drv.query("[data-testid=pty-auq-tabs]");
  const options = [];
  for (let i = 1; i <= 9; i++) {
    const o = await drv.query(`[data-auq-index="${i}"]`);
    if (o.matches) options.push(o.text);
  }
  return { text: card.text ?? "", tabs: tabs.matches ? tabs.text : null, options, height: card.rect?.h ?? 0 };
}

/** Everything the CLI wrote, verbatim, when the raw tap is armed (`LC_PTY_RAW_DUMP`). */
function rawTail(tag, bytes = 60_000) {
  const dir = process.env.LC_PTY_RAW_DUMP;
  if (!dir) return null;
  const f = join(dir, `${sid}.bin`);
  if (!existsSync(f)) return null;
  const buf = readFileSync(f);
  const tail = buf.subarray(Math.max(0, buf.length - bytes));
  const out = join(DUMP_DIR, `${stamp}-${tag}-raw.bin`);
  writeFileSync(out, tail);
  return out;
}

// ---------------------------------------------------------------- 1. provoke the question
if (!flag("no-send")) {
  const composer = await drv.query("[data-testid=composer]");
  if (!composer.matches) die("no composer in the audit instance — the session is not past its start-up screens");
  await drv.type("[data-testid=composer]", PROMPT);
  await sleep(400);
  await drv.key("Enter", [], "[data-testid=composer]");
  row("PASS", "prompt sent (one model turn, two questions)", `session ${sid.slice(0, 8)}`);
}

// ---------------------------------------------------------------- 2. the card appears
let card = null;
for (let i = 0; i < 180; i++) {
  await sleep(1000);
  card = await readCard();
  if (card && card.options.length) break;
}
if (!card || !card.options.length) {
  row("FAIL", "the AskUserQuestion card appeared", "no card with options in 180 s");
  finish();
}
const q1 = await captureScreen("q1");
const q1raw = rawTail("q1");
row(
  "PASS",
  "question 1 on the card",
  `${card.options.length} options · tabs=${card.tabs ? JSON.stringify(card.tabs) : "null"}`,
);
row(
  card.tabs ? "PASS" : "FAIL",
  "the card knows it is a MULTI-question menu",
  card.tabs ?? "no [data-testid=pty-auq-tabs] — the card renders as a single question (obs 25)",
);
console.log(`   · emulator screen → ${q1.path ?? "not captured"}${q1raw ? `\n   · raw PTY bytes → ${q1raw}` : ""}`);

// ---------------------------------------------------------------- 3. answer both questions
const answered = [];
for (let q = 0; q < 2; q++) {
  const before = card.options.join("|");
  const clicked = card.options[0];
  await drv.click('[data-auq-index="1"]');
  answered.push(clicked);
  let advanced = false;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const next = await readCard();
    if (!next) {
      card = null;
      break;
    }
    if (next.options.join("|") !== before) {
      card = next;
      advanced = true;
      break;
    }
    card = next;
  }
  row(
    advanced || card === null ? "PASS" : "FAIL",
    `answer ${q + 1} taken by the CLI`,
    card === null ? "the menu closed" : advanced ? `now: ${card.options.join(" · ").slice(0, 120)}` : "the card never advanced",
  );
  if (card === null) break;
}

// ---------------------------------------------------------------- 4. THE REVIEW SCREEN + Submit
const review = await captureScreen("review");
const reviewRaw = rawTail("review");
const reviewCard = await readCard();
console.log(
  `   · review emulator screen → ${review.path ?? "not captured"}${reviewRaw ? `\n   · raw PTY bytes → ${reviewRaw}` : ""}`,
);
if (reviewCard) {
  console.log(`   · review card options: ${JSON.stringify(reviewCard.options)}`);
  const submit = reviewCard.options.findIndex((o) => /submit/i.test(o ?? ""));
  if (submit >= 0) {
    // The card's own Submit row — the press this batch exists to make possible.
    const idx = (reviewCard.options[submit] ?? "").match(/^(\d)/)?.[1] ?? String(submit + 1);
    await drv.click(`[data-auq-index="${idx}"]`);
    row("PASS", "Submit pressed FROM THE CARD", reviewCard.options[submit]);
  } else {
    row(
      "FAIL",
      "Submit pressed FROM THE CARD",
      `the review screen's Submit row is not on the card: ${JSON.stringify(reviewCard.options)}`,
    );
  }
} else {
  // No card at the review step is only acceptable if the CLI already accepted both answers.
  row("PASS", "the menu closed without a review screen", "the CLI took both answers directly");
}

// ---------------------------------------------------------------- 5. the verdict: the transcript
const slug = ccProjectSlug(PROJECT_DIR);
const projDir = join(homedir(), ".claude", "projects", slug);
let verdict = null;
for (let i = 0; i < 60; i++) {
  await sleep(2000);
  verdict = toolResultWithBothAnswers(projDir);
  if (verdict) break;
}
row(
  verdict ? "PASS" : "FAIL",
  "the tool_result in Claude Code's OWN transcript carries BOTH answers",
  verdict ?? "no AskUserQuestion tool_result with two answers appeared in 120 s",
);

/**
 * The only verdict that counts, and it is deliberately hard to satisfy.
 *
 * Claude Code writes the answers back as one tool_result reading
 * `Your questions have been answered: "<question>"="<answer>", "<question>"="<answer>".`
 * Matching the words "fruit" and "colour" would NOT do: both appear in the question text the
 * launcher itself sent, so a run that delivered only the first answer — obs 25 exactly — would
 * still pass. What is counted is ANSWERED PAIRS, and there must be two of them.
 *
 * A false zero here is Claude Code changing that sentence; the record is printed on a miss so the
 * next reader sees the shape rather than guessing at it.
 */
function toolResultWithBothAnswers(dir) {
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => join(dir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  let sawResult = null;
  for (const f of files.slice(0, 3)) {
    for (const line of readFileSync(f, "utf8").split("\n")) {
      if (!line.trim() || !line.includes("questions have been answered")) continue;
      sawResult = line;
      const pairs = [...line.matchAll(/\\"([^"\\]{1,80})\\"=\\"([^"\\]{1,80})\\"/g)];
      if (pairs.length >= 2) {
        return `${f.split("/").pop()} · ${pairs.map(([, q, a]) => `${q} → ${a}`).join(" · ")}`;
      }
    }
  }
  if (sawResult) {
    console.log(`   · a tool_result was there but carried fewer than two answered pairs:\n     ${sawResult.slice(0, 400)}`);
  }
  return null;
}

finish();

function finish() {
  console.log("\n— auq-submit lines —");
  for (const r of rows) console.log(`${r.kind}  ${r.name}${r.detail ? ` — ${r.detail}` : ""}`);
  console.log(
    failed
      ? "\n✖ auq-submit: the card cannot carry a two-question AskUserQuestion end to end."
      : "\n✓ auq-submit: both answers reached the CLI and Submit was pressed from the card.",
  );
  process.exit(failed ? 1 : 0);
}
