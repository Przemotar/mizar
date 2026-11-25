#!/usr/bin/env node
// `pnpm survival` — the MEASUREMENT behind campaign criterion 1: "a session survives a launcher
// update (tmux PTY host) — ⟳ mid-turn, the SESSION and a running WORKER SUBAGENT both live".
//
// Why it exists: the only evidence for that criterion was one owner observation ("yes, it survived"),
// taken with no subagent running and — as this probe's own read-only check shows — on a launcher
// whose config carries no `pty_host` key at all. An observation that cannot say WHICH transport it
// measured cannot settle a criterion about a transport. This probe measures both halves (session +
// subagent) under BOTH hosts, on the AUDIT instance, and prints numbers: pids before and after,
// tick-file line counts, transcript bytes.
//
//   node e2e/survival-probe.mjs [--mode tmux|direct|both] [--port 1447] [--no-build] [--keep]
//   node e2e/survival-probe.mjs --mode host [--port 1447] [--ticks 30]      (Windows, T1819)
//
// `--mode host` (Windows) measures the session host with NO `pty_host` key in the audit config,
// i.e. the Windows default the owner's launcher runs. Two events, one session, one model turn:
//   Update  the launcher process dies (`taskkill /T /F`, harder than the Update's own exit(0)) and
//           the same exe starts again;
//   close   the window's X (WM_CLOSE) → "Keep running in background" clicked in the app's own
//           modal → the process exits by itself → the same exe starts again.
// After each: the host and claude pids are the ones from before, the session is listed under
// "Running in background", its Open re-attaches (the launcher logs `re-attached`, no new claude),
// and the subagent's tick file keeps growing from a writer under that claude with no gap beyond
// tolerance. At the end the SAME turn finishes (the main agent's DONE), then End ends it.
//
// What the ⟳ button actually does, and what this probe reproduces:
//   src/components/top-bar/AppBar.tsx:291        the "⟳ update +N" chip
//   src/components/top-bar/RebuildPanel.tsx:114  invoke("rebuild_launcher") → invoke("install_rebuilt")
//   src-tauri/src/rebuild.rs:879-925     install_rebuilt → run_plan(swap the bundle) → app.restart()
// `AppHandle::restart()` ends THIS process and re-execs the same binary with the same argv/env.
// Nothing in the codebase kills the session children on the way out (grep: no RunEvent/
// ExitRequested/cleanup handler), so what a session experiences is exactly: the launcher process
// goes away, then a new one starts. The probe reproduces that with SIGTERM + re-exec of the SAME
// audit binary and env. It never rebuilds a bundle mid-probe — the swap is irrelevant to survival,
// the process death is the whole event.
//
// FENCES. The probe touches its OWN audit instance only: own bundle identifier, own config dir, own
// port, own throwaway project, and a tmux session named after its own session uuid. The owner's
// launcher is located by `ps` at start-up and every signal is checked against that list before it is
// sent. No `lsof`, no screenshots, nothing deleted.
//
// Exit codes match the rest of e2e/: 0 every measurement ran and passed · 1 a measurement failed
// · 3 nothing could run (no evidence, which is NOT a pass).

import { spawn, spawnSync } from "node:child_process";
import { ccProjectSlug } from "./cc-project-slug.mjs";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { removeScratchDir, scratchCleanupLine } from "./scratch-dir.mjs";
import {
  AUDIT_IDENTIFIER,
  auditBinaryPath,
  auditConfigDir,
  auditTmuxSocket,
  backgroundWindowEnv,
  backgroundWindowHide,
  mainLauncherPids,
  pidAlive as winPidAlive,
  stopByPid, scratchRoot } from "./audit-instance.mjs";
import {
  ancestorHops,
  envBlock,
  hostLogEvents,
  isHostOf,
  normPath,
  parseProcessJson,
  tickStats,
  tickWriters,
} from "./survival-host.mjs";

const LAUNCHER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const value = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const PORT = Number(value("port", "1447"));
const MODE = value("mode", process.platform === "win32" ? "host" : "both");
const BUNDLE_ID = AUDIT_IDENTIFIER;
const PRODUCT = "Mizar Audit";
const CONFIG_DIR = join(homedir(), "Library", "Application Support", BUNDLE_ID);
const APP_BIN = join(
  LAUNCHER,
  "src-tauri/target/release/bundle/macos",
  `${PRODUCT}.app/Contents/MacOS/claude-launcher`,
);
// B340: the AUDIT twin's socket (`app_identity.rs`), never the owner's `claude-launcher`; sessions
// are named lc-<uuid>.
const TMUX_SOCKET = auditTmuxSocket();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toTimeString().slice(0, 8);

const results = [];
let failed = false;

function measure(mode, name, ok, detail) {
  results.push({ mode, name, ok, detail });
  if (!ok) failed = true;
  console.log(`${ok ? "PASS" : "FAIL"}  [${mode}] ${name}${detail ? ` — ${detail}` : ""}`);
}

function note(mode, name, detail) {
  results.push({ mode, name, ok: null, detail });
  console.log(`NOTE  [${mode}] ${name}${detail ? ` — ${detail}` : ""}`);
}

// The direct host is the CONTRAST run, and its expected outcome is death. Printing that as FAIL
// would make the probe red for working exactly as the transport documents itself, and a red that
// means "as designed" is how a gate stops being read. Survival lines there are recorded with their
// result and never touch the exit code; every non-survival line stays a real verdict in both modes.
function survival(mode, name, ok, detail) {
  if (mode === "tmux" || mode === "host") return measure(mode, name, ok, detail);
  results.push({ mode, name, ok: null, detail: `${ok ? "SURVIVED" : "DIED"} — ${detail}` });
  console.log(`CONTRAST  [${mode}] ${name} — ${ok ? "SURVIVED" : "DIED"} — ${detail}`);
}

function die(reason) {
  console.log(`\n✖ survival: nothing could run — ${reason}`);
  process.exit(3);
}

// ---------------------------------------------------------------- the process table
function psLines() {
  const out = spawnSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" });
  return (out.stdout ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = /^(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      return m ? { pid: Number(m[1]), ppid: Number(m[2]), cmd: m[3] } : null;
    })
    .filter(Boolean);
}

const pidAlive = (pid) => !!pid && spawnSync("kill", ["-0", String(pid)]).status === 0;

// The AUDIT instance's own log. The launcher says there what it did to the PTY — the trust-dialog
// confirm, the tmux host falling back — and a probe that reads only the screen cannot tell the
// launcher's action from its own. Never the owner's log: this path is the audit bundle identifier.
const LOG_FILE = join(homedir(), "Library", "Logs", BUNDLE_ID, `${PRODUCT}.log`);
function launcherLog(fromLine = 0) {
  try {
    const all = readFileSync(LOG_FILE, "utf8").split("\n");
    // The log is APPENDED to across runs, so an unscoped grep would happily find last night's
    // confirm line and call today's broken build green. Every caller passes a mark taken just
    // before the action it is about to score; a shrunken file (rotation) falls back to the whole.
    return all.length >= fromLine ? all.slice(fromLine) : all;
  } catch {
    return [];
  }
}

// Every launcher process that is NOT our audit binary is the owner's. Collected ONCE, before we
// start anything, and consulted before every signal: a probe that can reach his window is a probe
// that will, on the night it has a bug.
const FOREIGN_LAUNCHERS = (process.platform === "darwin" ? psLines() : [])
  .filter((p) => /claude-launcher/.test(p.cmd) && !p.cmd.startsWith(APP_BIN))
  .map((p) => p.pid);

function killMine(pid, signal = "SIGTERM") {
  if (!pid) return false;
  if (FOREIGN_LAUNCHERS.includes(pid)) {
    throw new Error(`refusing to signal pid ${pid} — it is not this probe's audit instance`);
  }
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- tmux (read-only helpers)
function tmux(args) {
  const out = spawnSync("tmux", ["-L", TMUX_SOCKET, ...args], { encoding: "utf8" });
  return { status: out.status, out: (out.stdout ?? "").trim(), err: (out.stderr ?? "").trim() };
}
const tmuxHasSession = (name) => tmux(["has-session", "-t", name]).status === 0;

// MEASURED, s842, and it cost this probe its first run: the launcher's tmux config sets
// `exit-empty off`, so the SERVER outlives its last session — and a server keeps the working
// directory it was started in. When that directory is a git worktree somebody has since removed,
// every pane the server opens afterwards inherits the dead cwd and `claude` exits in the same
// second with "The current working directory was deleted". The launcher logs `created tmux session`
// and then `ended: exit_code=Some(1) last_line=Some("no sessions")` — a session that never existed,
// reported as a session that ended. So the state of the socket is printed BEFORE anything is spawned.
function tmuxServerState() {
  const ls = tmux(["list-sessions", "-F", "#{session_name}"]);
  if (ls.status !== 0) return { server: false, sessions: [] };
  return { server: true, sessions: ls.out ? ls.out.split("\n") : [] };
}
const tmuxPanePid = (name) => Number(tmux(["display", "-p", "-t", name, "#{pane_pid}"]).out || 0);
const tmuxServerPid = (name) => Number(tmux(["display", "-p", "-t", name, "#{pid}"]).out || 0);

// ---------------------------------------------------------------- the audit instance
function writeConfig(projectDir, ptyHost) {
  mkdirSync(CONFIG_DIR, { recursive: true });
  const lines = [
    "agents:",
    "  - id: survival",
    "    label: Survival",
    `    working_dir: ${projectDir}`,
    "    locked: false",
    "    default_model: sonnet",
    '    default_permission: "on"',
    "    default_effort: auto",
    "",
  ];
  // `pty_host` is a TOP-LEVEL key (src-tauri/src/agents.rs:176 `load_pty_host`), and its ABSENCE is
  // the default this probe's second mode exists to measure — so the direct run writes no key at all
  // rather than `pty_host: direct`, which is what the owner's file actually looks like.
  if (ptyHost) lines.push(`pty_host: ${ptyHost}`, "");
  writeFileSync(join(CONFIG_DIR, "agents-config.yaml"), lines.join("\n"));
  // B419 (4): the spawn below asks for `permission: "on"` over HTTP, which the app refuses unless
  // its "Let local tools start sessions that skip permissions" setting is on - here, in the audit
  // instance's own config folder only.
  writeFileSync(join(CONFIG_DIR, "allow-external-bypass.txt"), "on\n");
}

const tokenPath = join(CONFIG_DIR, `control-token-${PORT}`);

function startApp() {
  rmSync(tokenPath, { force: true });
  const app = spawn(APP_BIN, ["--audit-driver"], {
    windowsHide: backgroundWindowHide(),
    env: { ...process.env, ...backgroundWindowEnv(), LC_HOOK_PORT: String(PORT), LC_AUDIT_DRIVER: "1" },
    stdio: "ignore",
    detached: true,
  });
  app.unref();
  return app.pid;
}

async function waitForToken(seconds = 40) {
  for (let i = 0; i < seconds; i++) {
    await sleep(1000);
    if (existsSync(tokenPath)) return readFileSync(tokenPath, "utf8").trim();
  }
  return null;
}

function api(token) {
  return async (path, body) => {
    const res = await fetch(`http://127.0.0.1:${PORT}${path}`, {
      method: body ? "POST" : "GET",
      headers: { "X-Launcher-Token": token, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    try {
      return { status: res.status, body: JSON.parse(text) };
    } catch {
      return { status: res.status, body: text };
    }
  };
}

// ---------------------------------------------------------------- work signals
// The tick file is written by a shell loop inside the subagent, and a shell can be ORPHANED: on the
// direct host the launcher's death closes the PTY, but a backgrounded `sleep` loop can outlive the
// model that started it. So the file is never read as proof on its own.
//
// MEASURED, s842, and it cost this probe a false FAIL: the subagent's own transcript bytes are NOT a
// live signal either. Claude Code flushes a subagent's `…/subagents/agent-*.jsonl` when its TURN
// ends, exactly as batch 8 found for the main transcript under an AskUserQuestion — so a subagent
// that is 60 s into a long tool call has a transcript frozen at the byte it started with. The first
// tmux run read that freeze as death while `ps` showed the loop running as a child of the live
// `claude`. The live signal is therefore the ANCESTRY: the shell writing the ticks is alive AND the
// session's `claude` pid is somewhere in its parent chain. That distinguishes a working subagent
// from an orphaned loop without waiting for a flush.
const tickCount = (file) => {
  try {
    return readFileSync(file, "utf8").trim().split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
};

/** Is a process writing `tickFile` alive with `claudePid` as an ancestor? Returns the shell's pid. */
function tickWriterUnder(tickFile, claudePid) {
  const rows = psLines();
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const writers = rows.filter((r) => r.cmd.includes(tickFile) && !r.cmd.includes("survival-probe"));
  for (const w of writers) {
    let cur = w;
    for (let hops = 0; hops < 12 && cur && cur.ppid > 1; hops++) {
      if (cur.ppid === claudePid) return { pid: w.pid, ancestor: claudePid, hops };
      cur = byPid.get(cur.ppid);
    }
  }
  return null;
}

function transcriptBytes(dir, { subagentsOnly }) {
  let total = 0;
  const walk = (d, depth) => {
    if (depth > 3 || !existsSync(d)) return;
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p, depth + 1);
      else if (entry.name.endsWith(".jsonl")) {
        const isSub = p.includes("/subagents/");
        if (subagentsOnly === isSub) total += statSync(p).size;
      }
    }
  };
  walk(dir, 0);
  return total;
}

// ---------------------------------------------------------------- one mode, end to end
async function runMode(mode) {
  const ptyHost = mode === "tmux" ? "tmux" : null;
  const projectDir = join(scratchRoot(), `survival-${mode}-${process.pid}`);
  const tickFile = join(projectDir, "ticks.txt");
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, "README.md"), "survival probe project\n");
  writeConfig(projectDir, ptyHost);
  const slug = ccProjectSlug(projectDir);
  const ccProjectDir = join(homedir(), ".claude", "projects", slug);

  console.log(`\n═══ ${mode} (pty_host ${ptyHost ?? "absent → direct"}) · ${now()} ═══`);

  let appPid = startApp();
  let token = await waitForToken();
  if (!token) {
    killMine(appPid);
    measure(mode, "audit instance up", false, `no control token on port ${PORT} in 40 s`);
    return;
  }
  let call = api(token);
  measure(mode, "audit instance up", true, `pid ${appPid}, port ${PORT}`);

  let sessionId = null;
  // Where this mode's log evidence starts. Taken BEFORE the spawn so nothing an earlier run wrote
  // can be read as this one's.
  const logMark = launcherLog().length;
  try {
    // ---------------------------------------------------------- 1. a session
    const spawned = await call("/orchestrator/spawn", {
      agent_id: "survival",
      label: "survival",
      overrides: { model: "sonnet", permission: "on" },
    });
    sessionId = spawned.body?.session_id ?? null;
    measure(mode, "session spawned", !!sessionId, sessionId ?? JSON.stringify(spawned.body).slice(0, 160));
    if (!sessionId) return;

    const tmuxName = `lc-${sessionId}`;
    // The claude process: in tmux mode the wrapper command line carries the uuid too, so the tmux
    // process itself is excluded by name — otherwise the probe would happily measure the survival
    // of the thing doing the hosting.
    const claudePid = () => {
      const row = psLines().find((p) => p.cmd.includes(sessionId) && !/(^|\/)tmux\b/.test(p.cmd));
      return row ? row : null;
    };
    let proc = null;
    for (let i = 0; i < 60 && !proc; i++) {
      await sleep(1000);
      proc = claudePid();
    }
    if (!proc) {
      // The launcher's own log says WHY better than the empty process table can: a tmux host that
      // never hosted anything logs `ended: exit_code=Some(1) last_line=Some("no sessions")`.
      const logFile = join(homedir(), "Library", "Logs", BUNDLE_ID, `${PRODUCT}.log`);
      const why = existsSync(logFile)
        ? readFileSync(logFile, "utf8")
            .split("\n")
            .filter((l) => l.includes(sessionId))
            .slice(-3)
            .join(" | ")
            .slice(0, 400)
        : "no audit log";
      measure(mode, "claude process found", false, `no claude process carrying the session uuid in 60 s · log: ${why}`);
      return;
    }
    const hostedByTmux = mode === "tmux" && tmuxHasSession(tmuxName);
    measure(
      mode,
      "claude process found",
      true,
      `pid ${proc.pid} ppid ${proc.ppid} · tmux session ${hostedByTmux ? `${tmuxName} (pane_pid ${tmuxPanePid(tmuxName)})` : "none"}`,
    );
    if (mode === "tmux" && !hostedByTmux) {
      measure(mode, "tmux host in force", false, "pty_host: tmux was configured but no lc-<uuid> session exists");
      return;
    }

    // ---------------------------------------------------------- 2. one real message → a subagent
    const prompt =
      `Do exactly this and nothing else. Use the Agent tool with subagent_type "general-purpose", ` +
      `model "sonnet", run_in_background true, description "tick", and this prompt: ` +
      `"Step 1: run this bash command with run_in_background true and timeout 600000: ` +
      `for i in $(seq 1 600); do echo $i >> ${tickFile}; sleep 1; done ` +
      `Step 2: then repeat twenty times: sleep 25 seconds, then run 'wc -l < ${tickFile}' and print ` +
      `the number you got. Step 3: reply DONE." ` +
      `After dispatching it, reply with the single word DISPATCHED.`;
    // s842 point 1 — this block used to ANSWER the dialog itself and leave a NOTE. A workaround
    // inside the instrument is how a defect survives a green run: the criterion asks whether a
    // first session in a new project STARTS under `pty_host: tmux`, and the launcher answering its
    // own trust dialog is the whole of that. So the probe now WATCHES the pane without touching it
    // and scores who cleared it — the launcher, or nobody.
    //
    // Two channels, because either alone has a false zero. The PANE says the dialog went away; the
    // launcher's own LOG says it was the launcher that made it go away
    // (`spawn_session_pty: confirmed workspace-trust dialog`). A pane that clears with no log line
    // means something else answered; a log line with a pane still showing the dialog means the
    // keys did not land. The false zero to name out loud: a project `claude` already trusts never
    // shows the dialog at all, and that is recorded as UNPROVEN, never as a pass — which is why
    // every run uses a NEW throwaway project directory.
    if (mode === "tmux") {
      let sawDialog = false;
      let confirmLine = null;
      for (let i = 0; i < 45 && !confirmLine; i++) {
        // The LOG is the primary channel, and it has to be: the launcher answers the dialog in
        // well under a second, which is faster than this loop's first `capture-pane` — so a
        // pane-only instrument reads a dialog that WAS answered as a dialog that never existed.
        // That false zero is not hypothetical; it is what the first run of this fixed build
        // produced ("never appeared", on a brand-new project that certainly showed one).
        confirmLine = launcherLog(logMark).find((l) => l.includes("confirmed workspace-trust dialog")) ?? null;
        if (confirmLine) break;
        const screen = tmux(["capture-pane", "-p", "-t", tmuxName]).out;
        if (/trust the files in this folder|trust this folder|quick safety check/i.test(screen)) sawDialog = true;
        await sleep(1000);
      }
      const unreadableInLog = launcherLog(logMark).some((l) =>
        l.includes("workspace-trust dialog is on screen but its selection is not readable"),
      );
      if (confirmLine) {
        measure(
          mode,
          "the launcher auto-confirms the workspace-trust dialog",
          true,
          confirmLine.slice(confirmLine.indexOf("spawn_session_pty")),
        );
      } else if (sawDialog) {
        measure(
          mode,
          "the launcher auto-confirms the workspace-trust dialog",
          false,
          `dialog on screen for 45s and no confirm line in the launcher's log (unreadable=${unreadableInLog})`,
        );
        // The rest of the run measures SURVIVAL, which needs a session that started. Answering the
        // dialog here keeps those numbers available, and the FAIL above already stands.
        tmux(["send-keys", "-t", tmuxName, "Down"]);
        await sleep(300);
        tmux(["send-keys", "-t", tmuxName, "Enter"]);
        await sleep(4000);
        note(mode, "workspace-trust dialog", "the probe answered it so the survival half can still be measured");
      } else {
        note(
          mode,
          "workspace-trust dialog",
          "neither on screen nor in the log — the project was already trusted, so this run proves NOTHING about the auto-confirm",
        );
      }
    }

    // Claude Code has its own start-up screens (trust dialog, banner); a write that lands before
    // they are past is REFUSED by `write_session` rather than queued, so the probe settles first and
    // then retries — a single 500 here would otherwise read as "the launcher cannot send".
    await sleep(20000);
    let sent = null;
    for (let i = 0; i < 6; i++) {
      sent = await call("/orchestrator/write", { session_id: sessionId, text: prompt });
      if (sent.status === 200) break;
      await sleep(10000);
    }
    measure(mode, "prompt delivered", sent.status === 200, `HTTP ${sent.status} ${sent.status === 200 ? "" : JSON.stringify(sent.body).slice(0, 140)}`);
    if (sent.status !== 200) return;

    let ticks = 0;
    let subBytes = 0;
    for (let i = 0; i < 180; i++) {
      await sleep(1000);
      ticks = tickCount(tickFile);
      subBytes = transcriptBytes(ccProjectDir, { subagentsOnly: true });
      if (ticks >= 8 && subBytes > 0) break;
    }
    measure(
      mode,
      "subagent is doing observable work",
      ticks >= 8 && subBytes > 0,
      `ticks=${ticks} · subagent transcript ${subBytes} B`,
    );
    if (!(ticks >= 8 && subBytes > 0)) return;

    // ---------------------------------------------------------- 3. ⟳, mid-work
    const before = {
      at: now(),
      launcher: appPid,
      claude: proc.pid,
      tmuxServer: mode === "tmux" ? tmuxServerPid(tmuxName) : 0,
      ticks,
      subBytes,
      sessionBytes: transcriptBytes(ccProjectDir, { subagentsOnly: false }),
    };
    console.log(`· ⟳ at ${before.at} — launcher ${before.launcher}, claude ${before.claude}, ticks ${before.ticks}`);
    killMine(appPid);
    for (let i = 0; i < 20 && pidAlive(appPid); i++) await sleep(1000);
    if (pidAlive(appPid)) killMine(appPid, "SIGKILL");
    await sleep(2000);
    appPid = startApp();
    token = await waitForToken();
    if (!token) {
      measure(mode, "launcher came back", false, "the relaunched instance never wrote a token");
      return;
    }
    call = api(token);
    measure(mode, "launcher came back", true, `new pid ${appPid} at ${now()}`);

    // ---------------------------------------------------------- 4. what survived
    const claudeAfter = claudePid();
    const sameProcess = !!claudeAfter && claudeAfter.pid === before.claude && pidAlive(before.claude);
    survival(
      mode,
      "the session's claude process survived the relaunch",
      sameProcess,
      claudeAfter
        ? `pid ${claudeAfter.pid} (was ${before.claude})`
        : `no claude process carries ${sessionId.slice(0, 8)}… any more (was ${before.claude})`,
    );
    if (mode === "tmux") {
      const serverAfter = tmuxServerPid(tmuxName);
      survival(
        mode,
        "the tmux server survived the relaunch",
        tmuxHasSession(tmuxName) && serverAfter === before.tmuxServer,
        `server pid ${serverAfter || "gone"} (was ${before.tmuxServer})`,
      );
    }

    // The re-attach: the launcher's own relaunch/resume path is a spawn carrying `resume_uuid`,
    // which re-uses the uuid and therefore the tmux session name (docs/PTY_TRANSPORT.md § tmux
    // host, "a spawn whose lc-<uuid> session already exists attaches to it"). Nothing in the app
    // does this by itself after a restart — the in-process registry is empty and the localStorage
    // snapshot is a RESPAWN list — so the probe drives the path the operator drives.
    const resumed = await call("/orchestrator/spawn", {
      agent_id: "survival",
      label: "survival",
      overrides: { resume_uuid: sessionId },
    });
    const resumedId = resumed.body?.session_id ?? null;
    await sleep(8000);
    const claudeAfterResume = claudePid();
    survival(
      mode,
      "the relaunched launcher re-attached the SAME process",
      !!claudeAfterResume && claudeAfterResume.pid === before.claude,
      `resume→ ${resumedId ? `${resumedId.slice(0, 8)}…` : JSON.stringify(resumed.body).slice(0, 120)} · claude pid ${claudeAfterResume?.pid ?? "none"} (was ${before.claude})`,
    );

    // The pane: the driver reads the DOM of the window the resume opened (a detached window, label
    // `detached_<label>_<sid8>` — src-tauri/src/sessions.rs:1847).
    const health = await call("/ui/health");
    const windows = health.body?.windows ?? [];
    const paneWindow = windows.find((w) => w.startsWith("detached_")) ?? null;
    const q = await call("/ui/query", {
      selector: "[data-testid='transcript']",
      ...(paneWindow ? { label: paneWindow } : {}),
    });
    const paneText = typeof q.body?.text === "string" ? q.body.text : "";
    measure(
      mode,
      "the pane shows a transcript after the relaunch",
      paneText.trim().length > 0,
      `window ${paneWindow ?? "main"} · ${paneText.length} chars${paneText ? `: "${paneText.replace(/\s+/g, " ").slice(0, 80)}…"` : ""}`,
    );

    // The subagent: tick file AND subagent transcript, both sampled across a window that starts
    // AFTER the relaunch — growth before it would prove nothing.
    const t0 = { ticks: tickCount(tickFile), sub: transcriptBytes(ccProjectDir, { subagentsOnly: true }) };
    await sleep(45000);
    const t1 = { ticks: tickCount(tickFile), sub: transcriptBytes(ccProjectDir, { subagentsOnly: true }) };
    const writer = tickWriterUnder(tickFile, before.claude);
    survival(
      mode,
      "the subagent is still working AFTER the relaunch",
      t1.ticks > t0.ticks && !!writer,
      `ticks ${t0.ticks} → ${t1.ticks} in 45 s · writer ${writer ? `pid ${writer.pid}, ${writer.hops + 1} hop(s) under claude ${before.claude}` : "NOT under the session's claude (orphan or gone)"} · subagent transcript ${t0.sub} → ${t1.sub} B (flushes at turn end — lagging by design)`,
    );
    if (t1.ticks > t0.ticks && !writer) {
      note(mode, "tick file grew with no live parent", "an orphaned shell loop, not a live subagent");
    }

    // ---------------------------------------------------------- 5. does it still answer?
    const marker = `SURVIVAL-${mode.toUpperCase()}-${Date.now()}`;
    const answerTarget = resumedId ?? sessionId;
    const sessionBefore = transcriptBytes(ccProjectDir, { subagentsOnly: false });
    const second = await call("/orchestrator/write", {
      session_id: answerTarget,
      text: `Reply with exactly ${marker} and nothing else.`,
    });
    let answered = false;
    for (let i = 0; i < 120; i++) {
      await sleep(1000);
      const files = existsSync(ccProjectDir)
        ? readdirSync(ccProjectDir).filter((f) => f.endsWith(".jsonl"))
        : [];
      answered = files.some((f) => {
        const body = readFileSync(join(ccProjectDir, f), "utf8");
        // Two occurrences: the echo of the instruction and the answer itself. One is just the prompt.
        return body.split(marker).length - 1 >= 2;
      });
      if (answered) break;
    }
    measure(
      mode,
      "the session answers one more message",
      answered,
      `write HTTP ${second.status} · transcript ${sessionBefore} B before · marker ${marker}`,
    );
  } finally {
    // ------------------------------------------------------------ cleanup: ours only
    if (flag("keep")) {
      console.log(`· --keep: audit instance ${appPid} and ${projectDir} stay up`);
    } else {
      killMine(appPid);
      if (sessionId && tmuxHasSession(`lc-${sessionId}`)) {
        const r = tmux(["kill-session", "-t", `lc-${sessionId}`]);
        console.log(`· tmux kill-session lc-${sessionId.slice(0, 8)}… exit=${r.status}`);
      }
      // T1856 row 11: the throwaway project goes; Claude Code's transcripts of it stay (evidence).
      const cleanup = removeScratchDir(projectDir, scratchRoot());
      if (cleanup.removed) console.log(`· removed the throwaway project ${projectDir}`);
      else if (scratchCleanupLine(cleanup)) console.log(scratchCleanupLine(cleanup));
    }
  }
}

// ---------------------------------------------------------------- Windows: the session host (T1819)
// Same questions as the tmux run, asked of `claude-session-host.exe`: does the session's `claude`
// (and the subagent working under it) outlive the launcher, and does the relaunched launcher get
// the SAME process back rather than a `--resume`? Only the process table and the paths differ.
const WIN_LOCAL = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
const WIN_LOG_DIR = join(WIN_LOCAL, AUDIT_IDENTIFIER, "logs");
// B279: the owner's hosts run under the current identifier, and those his pre-B279 build started
// under the old one keep running from the old folder after the update: both are his, never touched.
const OWNER_IDENTIFIERS = ["com.ptarkowski.mizar", "com.ptarkowski.coorbit", "com.tarkowski.claude-launcher"];
const TICK_EVERY_S = 10;
// A tick is `echo; sleep 10`, so a healthy gap is ~10-11 s. A paused writer (the host not draining
// the ConPTY while no launcher is attached: measured in step 1, without reading +0 ticks) shows as
// a gap well past this.
const TICK_GAP_TOLERANCE_S = 8;

function winProcs() {
  const ps =
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine | " +
    "ConvertTo-Json -Compress";
  const out = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return parseProcessJson(out.stdout ?? "");
}

/** Every line of every log the audit instance has (the live run and the rotated ones). */
function winLogLines() {
  if (!existsSync(WIN_LOG_DIR)) return [];
  const lines = [];
  for (const f of readdirSync(WIN_LOG_DIR)) {
    if (!f.endsWith(".log")) continue;
    try {
      lines.push(...readFileSync(join(WIN_LOG_DIR, f), "utf8").split(/\r?\n/));
    } catch {
      // Rotated away between readdir and read: the next read sees it under its new name.
    }
  }
  return lines;
}

/** WM_CLOSE to the audit instance's main window: what the X and the taskbar's Close send. */
function wmClose(pid) {
  spawnSync(
    "powershell",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue) | ForEach-Object { $_.CloseMainWindow() | Out-Null }`,
    ],
    { encoding: "utf8" },
  );
}

async function runHost() {
  const APP = auditBinaryPath(LAUNCHER);
  const CONFIG = auditConfigDir();
  const TICKS = Number(value("ticks", "30"));
  const MODEL = value("model", "haiku");
  if (!existsSync(APP)) {
    die(`no audit binary at ${APP} — build it: CARGO_TARGET_DIR=<abs>/src-tauri/target/audit pnpm tauri build --no-bundle -c e2e/audit-build.json`);
  }
  if (!existsSync(join(dirname(APP), "claude-session-host.exe"))) {
    die(`no claude-session-host.exe beside ${APP} — the host cannot run, so there is nothing to measure`);
  }
  const mode = "host";
  // The owner's launchers and the session hosts HIS launcher started: listed once, refused always.
  const ownerHosts = winProcs()
    .filter((r) => OWNER_IDENTIFIERS.some((id) => isHostOf(r.exe, id)))
    .map((r) => r.pid);
  const guardPids = [...mainLauncherPids(), ...ownerHosts];
  console.log(`· owner processes this probe will never signal: ${guardPids.join(", ") || "none"}`);
  const stop = (pid) => stopByPid(pid, { guardPids });

  const projectDir = join(scratchRoot(), `survival-host-${process.pid}`);
  const tickFile = join(projectDir, "ticks.txt");
  const tickFileBash = tickFile.replace(/\\/g, "/");
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, "README.md"), "survival probe project\n");
  // NO `pty_host` key: the probe measures the Windows default, which is what the owner runs.
  mkdirSync(CONFIG, { recursive: true });
  writeFileSync(
    join(CONFIG, "agents-config.yaml"),
    [
      "agents:",
      "  - id: survival",
      "    label: Survival",
      `    working_dir: ${projectDir}`,
      "    locked: false",
      `    default_model: ${MODEL}`,
      '    default_permission: "on"',
      "    default_effort: auto",
      "",
    ].join("\n"),
  );
  // B419 (4): this audit instance's own setting, so its `permission: "on"` spawn over HTTP is allowed.
  writeFileSync(join(CONFIG, "allow-external-bypass.txt"), "on\n");
  const ccProjectDir = join(homedir(), ".claude", "projects", ccProjectSlug(projectDir));
  const tokenFile = join(CONFIG, `control-token-${PORT}`);
  // MEASURED (s853, first run of this mode): an audit instance spawned from here ran DIRECT. This
  // probe usually runs under a `claude` that a session host started, and the host puts its claude
  // in a KILL_ON_JOB_CLOSE job without BREAKAWAY_OK, so every descendant, the audit launcher
  // included, fails `own_job_allows_breakaway` and falls back (log: "session host is not
  // available ... using direct"). The owner's launcher starts from Explorer, in no such job. So
  // the audit instance is created by WMI (`Win32_Process.Create`): its parent is the WMI provider,
  // outside every job of ours, like a launcher started from the Start menu.
  const start = () => {
    rmSync(tokenFile, { force: true });
    const envFile = join(CONFIG, "survival-env.json");
    writeFileSync(
      envFile,
      JSON.stringify(
        envBlock({ ...process.env, ...backgroundWindowEnv(), LC_HOOK_PORT: String(PORT), LC_AUDIT_DRIVER: "1" }),
      ),
    );
    const ps =
      `$env_ = Get-Content -Raw -LiteralPath '${envFile}' | ConvertFrom-Json; ` +
      `$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ` +
      `ShowWindow = [uint16]${backgroundWindowHide() ? 0 : 1}; EnvironmentVariables = [string[]]$env_ }; ` +
      `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ ` +
      `CommandLine = '"${APP}" --audit-driver'; CurrentDirectory = '${LAUNCHER}'; ProcessStartupInformation = $si }; ` +
      `"$($r.ReturnValue) $($r.ProcessId)"`;
    const out = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8" });
    rmSync(envFile, { force: true });
    const m = /^0 (\d+)/m.exec(out.stdout ?? "");
    if (!m) console.log(`· WMI start failed: ${(out.stdout ?? "").trim()} ${(out.stderr ?? "").trim().slice(0, 300)}`);
    return m ? Number(m[1]) : null;
  };
  const token = async () => {
    for (let i = 0; i < 60; i++) {
      await sleep(1000);
      if (existsSync(tokenFile)) return readFileSync(tokenFile, "utf8").trim();
    }
    return null;
  };
  // Every driver verb goes to the MAIN window: that is where "Running in background" and the close
  // modal live.
  const ui = (call) => (verb, payload) => call(`/ui/${verb}`, { label: "main", ...payload });

  console.log(`\n═══ host (pty_host absent → the Windows default) · ${now()} ═══`);
  let appPid = start();
  let tok = await token();
  if (!tok) {
    stop(appPid);
    measure(mode, "audit instance up", false, `no control token on port ${PORT} in 60 s`);
    return;
  }
  let call = api(tok);
  measure(mode, "audit instance up", true, `pid ${appPid}, port ${PORT}`);

  let sessionId = null;
  let hostPid = null;
  let claudePid = null;
  let ended = false;
  try {
    const spawned = await call("/orchestrator/spawn", {
      agent_id: "survival",
      label: "survival",
      overrides: { model: MODEL, permission: "on" },
    });
    sessionId = spawned.body?.session_id ?? null;
    measure(mode, "session spawned", !!sessionId, sessionId ?? JSON.stringify(spawned.body).slice(0, 160));
    if (!sessionId) return;

    let started = null;
    for (let i = 0; i < 60 && !started; i++) {
      await sleep(1000);
      started = hostLogEvents(winLogLines(), sessionId).find((e) => e.kind === "started") ?? null;
    }
    if (!started) {
      const fellBack = winLogLines().filter((l) => l.includes("session host not used") || l.includes("using direct"));
      measure(
        mode,
        "the Windows default is the session host",
        false,
        `no "session host started" line for ${sessionId} in 60 s · fallback lines: ${fellBack.slice(-2).join(" | ") || "none"}`,
      );
      return;
    }
    hostPid = started.hostPid;
    claudePid = started.claudePid;
    const hostRow = winProcs().find((r) => r.pid === hostPid);
    measure(
      mode,
      "the Windows default is the session host",
      !!hostRow && isHostOf(hostRow.exe, AUDIT_IDENTIFIER) && !!claudePid,
      `host pid ${hostPid} (${hostRow?.exe ?? "not in the process table"}), claude pid ${claudePid}, host's parent ${hostRow?.ppid} (launcher ${appPid})`,
    );
    if (!hostRow || !claudePid) return;

    // ONE model turn: the main agent dispatches ONE foreground subagent that runs ONE foreground
    // Bash loop, so the main turn stays open until the loop ends. Timestamps make gaps measurable.
    const loop = `for i in $(seq 1 ${TICKS}); do echo $i $(date +%s) >> ${tickFileBash}; sleep ${TICK_EVERY_S}; done`;
    const prompt =
      `Do exactly this and nothing else. Use the Agent tool (NOT in the background) with subagent_type ` +
      `"general-purpose", model "${MODEL}", description "tick", and this prompt: "Run exactly this one ` +
      `Bash command in the foreground (not in the background) with timeout 600000, then reply DONE: ${loop}" ` +
      `When the agent has returned, reply with the single word DONE.`;
    await sleep(15000);
    let sent = null;
    for (let i = 0; i < 6; i++) {
      sent = await call("/orchestrator/write", { session_id: sessionId, text: prompt });
      if (sent.status === 200) break;
      await sleep(10000);
    }
    measure(mode, "prompt delivered (model turn 1 of 1)", sent.status === 200, `HTTP ${sent.status}`);
    if (sent.status !== 200) return;

    const ticksNow = () => tickStats(existsSync(tickFile) ? readFileSync(tickFile, "utf8") : "");
    let t = ticksNow();
    for (let i = 0; i < 240 && t.count < 3; i++) {
      await sleep(1000);
      t = ticksNow();
    }
    const firstWriters = tickWriters(winProcs(), tickFile, claudePid);
    measure(
      mode,
      "the subagent is ticking under the session's claude",
      t.count >= 3 && firstWriters.some((w) => w.hops !== null),
      `ticks=${t.count} · writers ${JSON.stringify(firstWriters)}`,
    );
    if (t.count < 3) return;

    // Processes carrying the uuid that are not its host and not something the session's own claude
    // runs (a statusline command): a second `claude` here would be a resume beside the live one.
    const claudesOfSession = () => {
      const rows = winProcs();
      return rows.filter(
        (r) =>
          r.cmd.includes(sessionId) &&
          !isHostOf(r.exe, AUDIT_IDENTIFIER) &&
          (r.pid === claudePid || ancestorHops(rows, r.pid, claudePid) === null),
      );
    };

    // ------------------------------------------------ one relaunch, then what survived
    const afterRelaunch = async (path, before) => {
      tok = await token();
      if (!tok) {
        measure(mode, `[${path}] launcher came back`, false, "the relaunched instance never wrote a token");
        return false;
      }
      call = api(tok);
      measure(mode, `[${path}] launcher came back`, true, `new pid ${appPid} at ${now()}`);
      const claudes = claudesOfSession();
      measure(
        mode,
        `[${path}] host and claude are the same processes`,
        winPidAlive(hostPid) && winPidAlive(claudePid) && claudes.length === 1 && claudes[0].pid === claudePid,
        `host ${hostPid} alive=${winPidAlive(hostPid)} · claude ${claudePid} alive=${winPidAlive(claudePid)} · processes carrying the uuid: ${claudes.map((c) => `${c.pid} ${c.name}`).join(", ") || "none"}`,
      );

      // The owner's way back to it: the "Running in background" row, and its Open.
      const q = ui(call);
      const rowSel = `[data-testid='background-session-row'][data-session-id='${sessionId}']`;
      let listed = false;
      for (let i = 0; i < 30 && !listed; i++) {
        await sleep(1000);
        listed = (await q("query", { selector: rowSel })).status === 200;
      }
      const eventsBefore = hostLogEvents(winLogLines(), sessionId).length;
      measure(mode, `[${path}] listed under "Running in background"`, listed, listed ? "row present in the main window" : "no row in 30 s");
      if (listed) {
        const click = await q("click", { selector: `${rowSel} [data-testid='background-session-open']` });
        measure(mode, `[${path}] Open clicked`, click.status === 200, `HTTP ${click.status}${click.status === 200 ? "" : ` ${JSON.stringify(click.body).slice(0, 120)}`}`);
      }
      let events = [];
      for (let i = 0; i < 20; i++) {
        await sleep(1000);
        events = hostLogEvents(winLogLines(), sessionId).slice(eventsBefore);
        if (events.length) break;
      }
      const claudesAfterOpen = claudesOfSession();
      measure(
        mode,
        `[${path}] Open RE-ATTACHED the same session (no resume)`,
        events.length > 0 &&
          events.every((e) => e.kind === "re-attached" && e.hostPid === hostPid) &&
          claudesAfterOpen.length === 1 &&
          claudesAfterOpen[0].pid === claudePid,
        `log: ${JSON.stringify(events)} · claude processes: ${claudesAfterOpen.map((c) => c.pid).join(", ") || "none"}`,
      );

      const t0 = ticksNow();
      await sleep(25000);
      const t1 = ticksNow();
      const writers = tickWriters(winProcs(), tickFile, claudePid);
      measure(
        mode,
        `[${path}] the subagent kept working through it`,
        t1.count > t0.count && t1.count > before.ticks && writers.some((w) => w.hops !== null),
        `ticks ${before.ticks} before → ${t0.count} at re-attach → ${t1.count} 25 s later · largest gap so far ${t1.maxGap} s · writers ${JSON.stringify(writers)}`,
      );
      return true;
    };

    // ---- Update: the process dies, the same exe starts again.
    let before = { ticks: ticksNow().count };
    console.log(`· ⟳ Update at ${now()} — launcher ${appPid}, host ${hostPid}, claude ${claudePid}, ticks ${before.ticks}`);
    const killed = stop(appPid);
    for (let i = 0; i < 20 && winPidAlive(appPid); i++) await sleep(500);
    note(mode, "[update] launcher stopped", `${killed.reason} · alive=${winPidAlive(appPid)}`);
    await sleep(2000);
    appPid = start();
    if (!(await afterRelaunch("update", before))) return;

    // ---- close: X → "Keep running in background" → the process exits on its own.
    before = { ticks: ticksNow().count };
    console.log(`· close at ${now()} — launcher ${appPid}, ticks ${before.ticks}`);
    wmClose(appPid);
    let keep = null;
    for (let i = 0; i < 15 && !keep; i++) {
      await sleep(1000);
      if ((await ui(call)("query", { selector: "[data-testid='confirm-choice-keep']" })).status === 200) {
        keep = await ui(call)("click", { selector: "[data-testid='confirm-choice-keep']" });
      }
    }
    measure(mode, "[close] the X asked keep-or-end and Keep was clicked", keep?.status === 200, keep ? `HTTP ${keep.status}` : "no keep choice in 15 s");
    for (let i = 0; i < 30 && winPidAlive(appPid); i++) await sleep(1000);
    const exited = !winPidAlive(appPid);
    measure(mode, "[close] the launcher exited by itself", exited, exited ? `pid ${appPid} gone` : `pid ${appPid} still alive 30 s after Keep`);
    if (!exited) stop(appPid);
    await sleep(2000);
    appPid = start();
    if (!(await afterRelaunch("close", before))) return;

    // ---- the SAME turn finishes: the loop's last tick, then the main agent's DONE.
    const mainJsonl = join(ccProjectDir, `${sessionId}.jsonl`);
    const doneSeen = () => {
      try {
        return readFileSync(mainJsonl, "utf8")
          .split(/\r?\n/)
          .some((l) => l.includes('"type":"assistant"') && /"text":"\s*DONE\.?\s*"/.test(l));
      } catch {
        return false;
      }
    };
    const deadline = Date.now() + (TICKS * TICK_EVERY_S + 180) * 1000;
    while (Date.now() < deadline && !doneSeen()) await sleep(5000);
    const final = ticksNow();
    const jsonls = existsSync(ccProjectDir) ? readdirSync(ccProjectDir).filter((f) => f.endsWith(".jsonl")) : [];
    measure(
      mode,
      "the same turn finished after both relaunches",
      doneSeen() && final.count === TICKS,
      `ticks ${final.count}/${TICKS} (first ${final.first}, last ${final.last}) · DONE in ${sessionId}.jsonl: ${doneSeen()} · transcripts in the project: ${jsonls.length}`,
    );
    measure(
      mode,
      `no tick gap beyond ${TICK_EVERY_S}+${TICK_GAP_TOLERANCE_S} s across both relaunches`,
      final.maxGap > 0 && final.maxGap <= TICK_EVERY_S + TICK_GAP_TOLERANCE_S,
      `largest gap ${final.maxGap} s (after the tick at ${final.maxGapAfter})`,
    );

    // ---- End: X → "End 1 session" ends claude and its host.
    wmClose(appPid);
    for (let i = 0; i < 15; i++) {
      await sleep(1000);
      if ((await ui(call)("query", { selector: "[data-testid='confirm-choice-end']" })).status === 200) {
        await ui(call)("click", { selector: "[data-testid='confirm-choice-end']" });
        break;
      }
    }
    for (let i = 0; i < 20 && (winPidAlive(hostPid) || winPidAlive(appPid)); i++) await sleep(1000);
    ended = !winPidAlive(hostPid);
    measure(mode, "End ended the session and its host", ended, `host ${hostPid} alive=${winPidAlive(hostPid)} · claude ${claudePid} alive=${winPidAlive(claudePid)}`);
  } finally {
    if (flag("keep")) {
      console.log(`· --keep: audit instance ${appPid} and ${projectDir} stay up`);
    } else {
      if (winPidAlive(appPid)) console.log(`· audit instance: ${stop(appPid).reason}`);
      // Our host only: its exe lives under the AUDIT identifier and it serves our uuid.
      if (hostPid && !ended && winPidAlive(hostPid)) {
        const row = winProcs().find((r) => r.pid === hostPid);
        if (row && isHostOf(row.exe, AUDIT_IDENTIFIER) && normPath(row.cmd).includes(sessionId)) {
          console.log(`· our session host: ${stop(hostPid).reason}`);
        }
      }
      const cleanup = removeScratchDir(projectDir, scratchRoot());
      if (cleanup.removed) console.log(`· removed the throwaway project ${projectDir}`);
      else if (scratchCleanupLine(cleanup)) console.log(scratchCleanupLine(cleanup));
    }
  }
}

// ---------------------------------------------------------------- main
if (MODE === "host") {
  if (process.platform !== "win32") die("--mode host measures the Windows session host");
  await runHost();
} else {
if (process.platform !== "darwin") die("this probe drives a macOS .app bundle (on Windows: --mode host)");
if (!existsSync(APP_BIN)) {
  die(
    `no audit bundle at ${APP_BIN} — build it first: ` +
      `nice -n 19 pnpm tauri build -c '{"identifier":"${BUNDLE_ID}","productName":"${PRODUCT}"}'`,
  );
}
if (spawnSync("tmux", ["-V"], { encoding: "utf8" }).status !== 0) {
  die("no tmux on PATH — the tmux half of this measurement cannot run, and half a measurement is not one");
}
console.log(`· owner launcher processes this probe will never signal: ${FOREIGN_LAUNCHERS.join(", ") || "none running"}`);
const socket = tmuxServerState();
console.log(
  `· tmux socket ${TMUX_SOCKET}: ${socket.server ? `server up, ${socket.sessions.length} session(s) [${socket.sessions.join(", ")}]` : "no server"}`,
);
if (socket.server && socket.sessions.length === 0) {
  console.log(
    "  ⚠ an EMPTY server is a survivor of an earlier run; if it was started in a directory that no " +
      "longer exists, every session it hosts dies instantly. Nothing is killed here — `tmux -L " +
      `${TMUX_SOCKET} kill-server\` is the operator's call, and it is safe only while that list is empty.`,
  );
}

const modes = MODE === "both" ? ["tmux", "direct"] : [MODE];
for (const mode of modes) {
  if (!["tmux", "direct"].includes(mode)) die(`unknown --mode ${mode}`);
  await runMode(mode);
}
}

console.log("\n— survival lines —");
for (const r of results) {
  console.log(`${r.ok === null ? "····" : r.ok ? "PASS" : "FAIL"}  [${r.mode}] ${r.name}${r.detail ? ` — ${r.detail}` : ""}`);
}
console.log(
  failed
    ? "\n✖ survival: at least one measurement failed — read the numbers, not this line."
    : "\n✓ survival: every measurement ran and passed.",
);
process.exit(failed ? 1 : 0);
