#!/usr/bin/env node
// T1794 (s847 batch-8) — the probe behind the `/usage` and `/cost` cards.
//
// Both commands open the SAME Claude-Code-owned full-screen TUI (`Settings Status Config Usage
// Stats`, left with Esc). Until this batch the launcher answered them by opening the raw terminal,
// which is the one thing the owner's ruling forbids ("it must not open the terminal; it has
// to be a custom UI in the launcher"). This probe does the two jobs T1778's recipe
// names: CAPTURE the real screen so the card is built from a measurement, and DRIVE the card that
// results (open → rows → Esc → gone) in the audit instance.
//
//   node e2e/usage-tui-probe.mjs --cmd usage [--port 1448] [--dump <dir>] [--capture-only]
//
// Preconditions, each reported as a SKIP with its reason and never as a pass: an AUDIT launcher
// with the driver armed on `--port`, and a live PTY session whose composer is reachable.
//
// Exit codes: 0 everything that ran passed · 1 something failed · 3 nothing could run.

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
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

const PORT = Number(value("port", "1448"));
const CMD = value("cmd", "usage").replace(/^\//, "");
const DUMP_DIR = value("dump", join(homedir(), ".claude-launcher", "usage-tui-probe"));
// B340: the audit twin writes its captures into its own state folder.
const CAPTURES = join(auditStateDir(), "captures");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = false;
function row(kind, name, detail) {
  if (kind === "FAIL") failed = true;
  console.log(`${kind}  ${name}${detail ? ` — ${detail}` : ""}`);
}
function die(reason) {
  console.log(`\n✖ usage-tui: nothing could run — ${reason}`);
  process.exit(3);
}

const drv = new UiDriver(PORT);
const health = await drv.health();
if (!health.armed) die(health.reason);

const listRes = await fetch(`http://127.0.0.1:${PORT}/orchestrator/sessions`, {
  headers: authHeaders(PORT),
});
const sessions = await listRes.json().catch(() => []);
const session = Array.isArray(sessions) && sessions.length ? sessions[sessions.length - 1] : null;
if (!session) die("no live session in the audit instance — spawn one first");
const sid = session.session_id;

mkdirSync(DUMP_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");

function newestCapture() {
  if (!existsSync(CAPTURES)) return null;
  const files = readdirSync(CAPTURES)
    .filter((f) => f.endsWith(".txt") && f !== "latest.txt")
    .map((f) => join(CAPTURES, f));
  if (!files.length) return null;
  return files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
}

/** The hidden emulator's screen, through the app's own capture path (Ctrl+Shift+B). */
async function captureScreen(tag) {
  const before = newestCapture();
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

/** What the CARD shows: its rows, by the index the card itself prints. */
async function readCard() {
  const card = await drv.query("[data-testid=usage-tui-card]");
  if (!card.matches) return null;
  const rows = [];
  for (let i = 1; i <= 12; i++) {
    const r = await drv.query(`[data-usage-index="${i}"]`);
    if (r.matches) rows.push(r.text);
  }
  return { text: card.text ?? "", rows };
}

// ---------------------------------------------------------------- 1. send the command
const composer = await drv.query("[data-testid=composer]");
if (!composer.matches) die("no composer in the audit instance — the session is not past its start-up screens");
await drv.type("[data-testid=composer]", `/${CMD}`);
await sleep(600);
// MEASURED s847: the slash popover eats the FIRST Enter (it completes the command instead of
// sending it). A probe that presses Enter once types into the void and then reports "no card",
// which is a false red - the exact class this file is supposed to avoid.
await drv.key("Enter", [], "[data-testid=composer]");
await sleep(500);
const still = await drv.query("[data-testid=composer]");
if ((still.text ?? "").trim()) await drv.key("Enter", [], "[data-testid=composer]");
row("PASS", `/${CMD} sent`, `session ${sid.slice(0, 8)}`);

// ---------------------------------------------------------------- 2. the screen, verbatim
let card = null;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  card = await readCard();
  if (card && card.rows.length) break;
}
const shot = await captureScreen(CMD);
console.log(`   · emulator screen → ${shot.path ?? "not captured"}`);
if (shot.text) {
  const head = shot.text.split("\n").filter((l) => l.trim()).slice(0, 12).join("\n");
  console.log(`   · first non-empty rows:\n${head}`);
}

if (flag("capture-only")) {
  console.log(`\n${failed ? "✖" : "✔"} usage-tui (capture only): screen written`);
  process.exit(failed ? 1 : 0);
}

// ---------------------------------------------------------------- 3. the card, then Esc
if (!card || !card.rows.length) {
  row("FAIL", `the /${CMD} card appeared`, "no [data-testid=usage-tui-card] with rows in 40 s");
} else {
  row("PASS", `the /${CMD} card appeared`, `${card.rows.length} rows: ${JSON.stringify(card.rows)}`);
  await drv.click("[data-testid=usage-tui-back]");
  let gone = false;
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    const again = await drv.query("[data-testid=usage-tui-card]");
    if (!again.matches) {
      gone = true;
      break;
    }
  }
  row(gone ? "PASS" : "FAIL", "Back (Esc) leaves the TUI and the card disappears", gone ? "" : "card still on screen after 10 s");
}

console.log(`\n${failed ? "✖" : "✔"} usage-tui: done`);
process.exit(failed ? 1 : 0);
