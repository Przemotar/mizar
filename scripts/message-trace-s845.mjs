#!/usr/bin/env node
/**
 * message-trace-s845.mjs — T1762 (card L21): where does ONE message wait, and when is it delivered?
 *
 * The question this answers is the owner's from s842 obs 22 ("Computing... forever, the messages
 * never reached the CLI"): when a send does not land, WHICH hop swallowed it? Each hop below is
 * observable on its own, from a different artefact, so the trace can name the first one that is
 * missing instead of inferring a cause:
 *
 *   1. composer      the driver channel typed the text and pressed Enter (`/ui/type`, `/ui/key`)
 *   2. launcher      the app's own log line for the write (`write_session` / `pty write`)
 *   3. PTY bytes     the bracketed-paste wrap and the CR, in the raw tap (LC_PTY_RAW_DUMP)
 *   4. transcript    Claude Code's OWN user record for that text - the delivery evidence
 *   5. assistant     the first assistant record after it - the turn started
 *
 * A hop that cannot be observed SAYS SO (`NOT ARMED`, `NOT FOUND`), and the verdict names the last
 * hop that was reached. Nothing is interpolated: this instrument exists because an inferred
 * "delivered" is what the card removes from the UI.
 *
 * Usage (needs a launcher started with `--audit-driver` / LC_AUDIT_DRIVER=1, and a session open):
 *   node scripts/message-trace-s845.mjs [--port 1446] [--text "..."] [--wait 45]
 *                                       [--interrupt] [--raw-dump <dir>] [--json out.json]
 *
 * `--interrupt` sends Esc mid-turn and then a SECOND message, which is how the queue behaviour in
 * `docs/send-and-queue-semantics.md` is checked rather than assumed.
 *
 * Exit 0 = the message was delivered (a transcript record carries it) · 1 = it was not · 3 = the
 * trace could not run (no armed instance, no session), which is NOT a failure of the app.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { appConfigDir, controlToken } from "../e2e/control-token.mjs";

/**
 * The token for this port, looking in the AUDIT bundle's config dir too.
 *
 * `e2e/control-token.mjs` resolves the main app's identifier; the acceptance recipe runs a separate
 * audit bundle (`...-audit`) with its own config dir and its own per-launch token, and that is the
 * instance a trace is normally pointed at. Both are tried, in that order, and the failure names
 * both paths rather than reporting "no armed launcher" for a token problem.
 */
function traceToken(port) {
  const direct = controlToken(port);
  if (direct) return { token: direct, from: "the default config dir (or LC_CONTROL_TOKEN)" };
  const auditPath = join(`${appConfigDir()}-audit`, `control-token-${port}`);
  if (existsSync(auditPath)) {
    const t = readFileSync(auditPath, "utf8").trim();
    if (t) return { token: t, from: auditPath };
  }
  return { token: null, from: `${appConfigDir()}-audit` };
}

let TOKEN = null;
const authHeaders = (port, extra = {}) => (TOKEN ? { ...extra, "X-Launcher-Token": TOKEN } : { ...extra });

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i > -1 && argv[i + 1] ? argv[i + 1] : d;
};
const PORT = Number(arg("port", "1446"));
const WAIT_S = Number(arg("wait", "45"));
const RAW_DUMP = arg("raw-dump", process.env.LC_PTY_RAW_DUMP ?? null);
const JSON_OUT = arg("json", null);
const WITH_INTERRUPT = argv.includes("--interrupt");
/** A marker the transcript can be searched for without matching anything else on the machine. */
const STAMP = `trace-${Date.now().toString(36)}`;
const TEXT = arg("text", `say ok and nothing else (${STAMP})`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();

async function api(path, body) {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    method: body ? "POST" : "GET",
    headers: authHeaders(PORT, { "Content-Type": "application/json" }),
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  if (!res) return null;
  return res.json().catch(() => null);
}

// ---------------------------------------------------------------- the artefacts each hop leaves
/** The launcher's own log file (tauri-plugin-log writes it next to the app's data). */
function launcherLogPath() {
  // The AUDIT bundle logs under its own identifier, exactly as it keeps its own config dir - the
  // first cut of this probe looked only at the main app's and reported the hop as NOT FOUND while
  // the write had plainly happened (the PTY tap and the transcript both carried it).
  const logs = join(homedir(), "Library", "Logs");
  const mac = join(logs, "com.ptarkowski.mizar");
  const macAudit = join(logs, "com.ptarkowski.mizar-audit");
  for (const dir of [macAudit, mac, join(homedir(), ".claude-launcher", "logs")]) {
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".log"))
      .map((f) => ({ f, at: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.at - a.at);
    if (files.length) return join(dir, files[0].f);
  }
  return null;
}

/** The last 800 lines of the log, as text. `null` = no log to read. */
function logTail(path) {
  if (!path || !existsSync(path)) return null;
  const raw = readFileSync(path, "utf8");
  const lines = raw.split("\n");
  // The log is timestamped per line; anything cheaper than parsing every stamp would be a guess, so
  // the tail is scanned and the caller matches on content.
  return lines.slice(Math.max(0, lines.length - 800)).join("\n");
}

/** Where Claude Code writes this session's transcript. */
function transcriptPath(workingDir, sessionId) {
  if (!workingDir || !sessionId) return null;
  const sanitized = workingDir.replace(/[/\\.]/g, "-");
  const p = join(homedir(), ".claude", "projects", sanitized, `${sessionId}.jsonl`);
  return existsSync(p) ? p : null;
}

/** The first record whose text contains `needle`, with its timestamp. */
function findInTranscript(path, needle, role) {
  if (!path || !existsSync(path)) return null;
  const rows = readFileSync(path, "utf8").split("\n").filter(Boolean);
  for (const line of rows) {
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (role && r.type !== role) continue;
    const content = r?.message?.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content.map((b) => (typeof b?.text === "string" ? b.text : "")).join("\n")
          : "";
    if (needle ? text.includes(needle) : true) {
      return { at: Date.parse(r.timestamp ?? "") || null, uuid: r.uuid ?? null, type: r.type };
    }
  }
  return null;
}

/** The raw PTY tap, if it was armed for this session. */
function rawDumpHit(dir, sessionId, needle) {
  if (!dir) return { state: "NOT ARMED", detail: "LC_PTY_RAW_DUMP was not set for the launcher" };
  const f = join(dir, `${sessionId}.bin`);
  if (!existsSync(f)) return { state: "NOT FOUND", detail: `no ${sessionId}.bin in ${dir}` };
  const buf = readFileSync(f);
  const text = buf.toString("latin1");
  const at = text.lastIndexOf(needle);
  if (at < 0) return { state: "NOT FOUND", detail: `the text is not in ${f}` };
  const before = text.slice(Math.max(0, at - 200), at);
  const after = text.slice(at, at + needle.length + 400);
  // BOTH halves of the wrap, because only the pair means "this went out as a paste": ESC[200~
  // precedes the text, ESC[201~ follows it, and the CR is written separately afterwards.
  const opened = before.includes("[200~");
  const closed = after.includes("[201~");
  const wrap = opened && closed
    ? "wrapped"
    : opened || closed
      ? "half-seen (the tap window cut it)"
      : "not used - the legacy split-CR path";
  const cr = after.includes(String.fromCharCode(13)) ? "present" : "ABSENT";
  return { state: "SEEN", detail: `bracketed paste ${wrap}, CR ${cr}` };
}

// ---------------------------------------------------------------- run
const trace = [];
const mark = (hop, state, detail) => {
  const at = now();
  const prev = trace[trace.length - 1];
  trace.push({ hop, state, detail, at, deltaMs: prev ? at - prev.at : 0 });
  const d = prev ? ` (+${at - prev.at} ms)` : "";
  console.log(`${state === "SEEN" ? "✓" : state === "SENT" ? "→" : "✗"} ${hop.padEnd(12)} ${state}${d}${detail ? ` — ${detail}` : ""}`);
};

const resolved = traceToken(PORT);
TOKEN = resolved.token;
if (!TOKEN) {
  console.error(`message-trace: no control token for port ${PORT} (looked in ${resolved.from}). Nothing was traced.`);
  process.exit(3);
}

const health = await api("/ui/health");
if (!health || health.driver !== "armed") {
  console.error(
    "message-trace: no armed launcher on port " + PORT +
      " — start it with `--audit-driver` (or LC_AUDIT_DRIVER=1). Nothing was traced.",
  );
  process.exit(3);
}

const sessions = await api("/orchestrator/sessions");
const session = Array.isArray(sessions) ? sessions.find((s) => s.session_id) : null;
if (!session) {
  console.error("message-trace: the launcher has no open session to send into. Nothing was traced.");
  process.exit(3);
}
console.log(`message-trace-s845 — session ${session.session_id} in ${session.working_dir}\n`);
console.log(`text: ${TEXT}\n`);

await api("/ui/type", { selector: "[data-testid=composer]", text: TEXT });
await sleep(250);
await api("/ui/key", { selector: "[data-testid=composer]", key: "Enter" });
mark("composer", "SENT", "typed through the driver channel and Enter pressed");

// 2. the launcher's own log
await sleep(800);
const logPath = launcherLogPath();
const recentLog = logTail(logPath);
if (recentLog === null) {
  mark("launcher", "NOT FOUND", "no launcher log file on this machine - the hop cannot be observed");
} else if (recentLog.includes(session.session_id)) {
  mark("launcher", "SEEN", `${logPath} carries this session id`);
} else {
  mark("launcher", "NOT FOUND", `${logPath} has no line for this session since the send`);
}

// 3. the PTY bytes
const raw = rawDumpHit(RAW_DUMP, session.session_id, STAMP);
mark("pty-bytes", raw.state, raw.detail);

// 4. Claude Code's own record of the message - the delivery evidence
let delivered = null;
const tp = () => transcriptPath(session.working_dir, session.session_id);
for (let i = 0; i < WAIT_S; i++) {
  delivered = findInTranscript(tp(), STAMP, "user");
  if (delivered) break;
  await sleep(1000);
}
mark(
  "transcript",
  delivered ? "SEEN" : "NOT FOUND",
  delivered
    ? `Claude Code's own user record (uuid ${delivered.uuid})`
    : `no user record carrying the stamp after ${WAIT_S}s - the message is UNKNOWN, not "delivered"`,
);

// 5. the turn that answers it
let answered = null;
if (delivered) {
  for (let i = 0; i < WAIT_S; i++) {
    const path = tp();
    const rows = path ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [];
    const after = rows
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter((r) => r && r.type === "assistant" && (Date.parse(r.timestamp ?? "") || 0) >= (delivered.at ?? 0));
    if (after.length) {
      answered = { at: Date.parse(after[0].timestamp ?? "") || null };
      break;
    }
    await sleep(1000);
  }
}
mark("assistant", answered ? "SEEN" : "NOT FOUND", answered ? "the turn started" : "no assistant record after the message yet");

// ---------------------------------------------------------------- the interrupt + queue leg
let interruptLeg = null;
if (WITH_INTERRUPT) {
  console.log("\n-- interrupt leg (Esc mid-turn, then a second message) --");
  const second = `${STAMP}-b`;
  await api("/ui/key", { key: "Escape" });
  mark("interrupt", "SENT", "Esc through the driver channel");
  await sleep(1500);
  await api("/ui/type", { selector: "[data-testid=composer]", text: `say two (${second})` });
  await sleep(250);
  await api("/ui/key", { selector: "[data-testid=composer]", key: "Enter" });
  mark("composer-2", "SENT", "the second message, sent right after the interrupt");
  let second_delivered = null;
  for (let i = 0; i < WAIT_S; i++) {
    second_delivered = findInTranscript(tp(), second, "user");
    if (second_delivered) break;
    await sleep(1000);
  }
  mark(
    "transcript-2",
    second_delivered ? "SEEN" : "NOT FOUND",
    second_delivered ? "the second message landed too" : "the second message is UNKNOWN",
  );
  interruptLeg = { delivered: Boolean(second_delivered) };
}

const verdict = delivered
  ? "DELIVERED - Claude Code's own transcript carries the message"
  : "NOT DELIVERED - no transcript record; the last hop reached is above";
console.log(`\n${delivered ? "✓" : "✗"} ${verdict}`);

if (JSON_OUT) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(
    JSON_OUT,
    JSON.stringify({ session: session.session_id, text: TEXT, stamp: STAMP, trace, interruptLeg, delivered: Boolean(delivered) }, null, 2),
  );
}
process.exit(delivered ? 0 : 1);
