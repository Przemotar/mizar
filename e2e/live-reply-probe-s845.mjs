#!/usr/bin/env node
// T1764 (card L19) — the LIVE acceptance of the reply mirror, on a real session.
//
// The claim this probe exists to test is a claim about TIME: the pane shows the answer while
// Claude Code is printing it, i.e. BEFORE the transcript records it, and stops showing its own
// fragment the moment the transcript row lands. Unit tests can pin the parser and the swap; only a
// live session can prove the order, because the transcript's timing is Claude Code's, not ours.
//
// It drives a RUNNING audit instance through the UI driver channel (no OS input, no CDP — see
// `e2e/README.md`), sends one prompt, and then samples two things every 150 ms:
//
//   * the pane's own DOM: does `[data-testid=live-reply-fragment]` carry text?
//   * the session's transcript on disk: has an assistant record appeared that contains it?
//
// Verdict (all three, or it is a FAIL):
//   1. the fragment carried text at some point,
//   2. the FIRST time it did was before the transcript row that contains that text,
//   3. after that row, the fragment is gone and the rendered block is in the pane.
//
// It spends ONE model turn. Usage:
//   LC_CONTROL_TOKEN=$(cat "<audit config dir>/control-token-1446") \
//   node e2e/live-reply-probe-s845.mjs --port 1446 --project <the audit project dir>

import { readFileSync, readdirSync, statSync } from "node:fs";
import { ccProjectSlug } from "./cc-project-slug.mjs";
import { join } from "node:path";

const argv = process.argv.slice(2);
const value = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const PORT = Number(value("port", "1446"));
const PROJECT = value("project", null);
const PROMPT = value(
  "prompt",
  "In four sentences, explain why the sea is salty. Plain prose, no lists, no code.",
);
const TIMEOUT_MS = Number(value("timeout-s", "90")) * 1000;
const TOKEN = process.env.LC_CONTROL_TOKEN;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = false;
const step = (ok, name, detail) => {
  if (!ok) failed = true;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};
const die = (why) => {
  console.log(`\n✖ live-reply: nothing could run — ${why}`);
  process.exit(3);
};

if (!TOKEN) die("no LC_CONTROL_TOKEN (the launcher's per-launch token); the channel answers 403 without it");
if (!PROJECT) die("--project <dir> is required: the probe reads that project's transcript to time the row");

async function ui(verb, body) {
  const res = await fetch(`http://127.0.0.1:${PORT}/ui/${verb}`, {
    method: "POST",
    headers: { "X-Launcher-Token": TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  return res.json();
}

/** Claude Code's own transcript for this project — the newest `.jsonl` under its slug dir. */
function transcriptPath() {
  const dir = join(process.env.HOME, ".claude", "projects", ccProjectSlug(PROJECT));
  try {
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => ({ f, m: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    return files.length ? join(dir, files[0].f) : null;
  } catch {
    return null;
  }
}

/** The assistant prose currently in the transcript, newest last. */
function assistantTexts(path) {
  if (!path) return [];
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of raw.split("\n")) {
    if (!line.startsWith("{")) continue;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (r.type !== "assistant") continue;
    for (const b of r.message?.content ?? []) if (b.type === "text" && b.text) out.push(b.text);
  }
  return out;
}

const health = await ui("health");
if (health.driver !== "armed") die(`the UI driver is not armed (${JSON.stringify(health).slice(0, 120)})`);
step(true, "driver armed", `port ${PORT}`);

const before = transcriptPath();
const textsBefore = assistantTexts(before).length;

const typed = await ui("type", { selector: "[data-testid='composer']", text: PROMPT });
if (typed.ok === false) die(`the composer refused the text: ${JSON.stringify(typed).slice(0, 160)}`);
await ui("key", { key: "Enter", modifiers: [], selector: "[data-testid='composer']" });
const sentAt = Date.now();
step(true, "prompt sent", `${PROMPT.slice(0, 48)}…`);

let firstFragmentAt = null;
let firstFragmentText = null;
let rowAt = null;
let rowText = null;
let fragmentAfterRow = null;

while (Date.now() - sentAt < TIMEOUT_MS) {
  const q = await ui("query", { selector: "[data-testid='live-reply-fragment']" });
  const fragment = q.matches ? (q.text ?? "").trim() : "";
  if (!firstFragmentAt && fragment.length > 12) {
    firstFragmentAt = Date.now();
    firstFragmentText = fragment;
  }
  const texts = assistantTexts(transcriptPath());
  if (!rowAt && texts.length > textsBefore) {
    const head = (firstFragmentText ?? "").replace(/\s+/g, " ").slice(0, 40);
    const match = texts.slice(textsBefore).find((t) => !head || t.replace(/\s+/g, " ").includes(head));
    if (match) {
      rowAt = Date.now();
      rowText = match;
      // Give the pane one render to swap, then read the fragment again.
      await sleep(400);
      const after = await ui("query", { selector: "[data-testid='live-reply-fragment']" });
      fragmentAfterRow = after.matches ? (after.text ?? "").trim() : "";
      break;
    }
  }
  await sleep(150);
}

step(
  Boolean(firstFragmentAt),
  "the fragment carried the reply while it was being printed",
  firstFragmentText ? `${((firstFragmentAt - sentAt) / 1000).toFixed(1)} s after the send: "${firstFragmentText.slice(0, 70)}…"` : "never appeared",
);
step(
  Boolean(rowAt),
  "the transcript row landed",
  rowAt ? `${((rowAt - sentAt) / 1000).toFixed(1)} s after the send` : "no assistant record in the timeout",
);
if (firstFragmentAt && rowAt) {
  step(
    firstFragmentAt < rowAt,
    "the fragment was on screen BEFORE the transcript row",
    `fragment +${((firstFragmentAt - sentAt) / 1000).toFixed(1)} s vs row +${((rowAt - sentAt) / 1000).toFixed(1)} s`,
  );
  step(fragmentAfterRow === "", "the fragment was replaced when the row landed", fragmentAfterRow === "" ? "" : `still showing: "${fragmentAfterRow.slice(0, 70)}…"`);
  // The LAST list row, not the whole transcript: `/ui/query` caps `text` at 400 characters
  // (`src/lib/ui-driver.ts`), and a transcript is longer than that, so asking the container would
  // read the top of the conversation and report a false negative about its bottom.
  // The last FEW list rows, not the whole transcript: `/ui/query` caps `text` at 400 characters
  // (`src/lib/ui-driver.ts`), so asking the container would read the top of the conversation and
  // report a false negative about its bottom. The reply is not always the last row either - the
  // turn-end line (`Baked for 3s - done`) sits under it - so the tail is searched, not one row.
  const head = rowText.replace(/\s+/g, " ").slice(0, 40);
  let foundIn = null;
  for (let n = 1; n <= 5 && !foundIn; n++) {
    const row = await ui("query", { selector: `[data-index]:nth-last-child(${n})` });
    if (row.matches && (row.text ?? "").replace(/\s+/g, " ").includes(head)) foundIn = n;
  }
  step(
    foundIn !== null,
    "the rendered block is in the pane, in its place",
    foundIn !== null ? `row ${foundIn} from the end` : "not in the last 5 rows",
  );
}

console.log(failed ? "\n✖ live-reply: a step failed." : "\n✓ live-reply: the fragment streamed, then the row replaced it.");
process.exit(failed ? 1 : 0);
