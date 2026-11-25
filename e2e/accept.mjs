#!/usr/bin/env node
// `pnpm accept` — the acceptance recipe of `e2e/CONTRIBUTING.md § Acceptance with a real send`, as ONE
// command.
//
// Why it exists: the recipe is six steps (build an audit bundle · start it on its own port with the
// driver armed · read the per-launch token · open a session in a throwaway project · run the
// resume-composer probe WITH a real send · clean up), and every one of them has a way to look like
// a pass while proving nothing — a stale bundle, a launcher that was already running, a token read
// from the wrong app's config dir, a probe that SKIPPED. Typing it by hand is how a step gets
// dropped at the end of a long batch.
//
// It never touches the main launcher: its own bundle identifier, its own config dir, its own port.
// It spawns ONE real `claude` session (the point of `--with-send`), so it is not free.
//
//   node e2e/accept.mjs [--port 1446] [--keep] [--no-build] [--dir <trusted project dir>] [--auq]
//                       [--pty-host direct|tmux|host]
//                       [--no-send] [--build-timeout-min 15] [--probe-timeout-min 10]
//                       [--ignore-busy-tree] [--image] [--attach]
//
// `--attach` (T1874) adds a text + FILE send: a small file written into the project, pasted into the
// composer the way a file manager copy arrives (the driver's `paste` verb with `paths`), sent with a
// prompt, verdicted on ONE user turn in Claude Code's transcript carrying the prompt AND the path,
// and on the composer emptying. The `+` button's leg is not drivable: it opens the OS file dialog,
// which CDP cannot reach; it feeds the same `attachmentsStore.add` the paste does. OPT-IN: one turn.
//
// `--image` (T1855) adds a text + image send: a generated PNG pasted into the composer, the prompt
// "describe this image in one word" sent with it, verdicted on Claude Code's own transcript and on
// the composer emptying. OPT-IN like `--auq`: it spends one more model turn.
//
// EVERY STAGE HAS A CEILING (s845 L14 point 3). MEASURED: the L13 acceptance run started 23:49 and
// was still alive at 08:48 the next morning - 9 h stuck inside `tsc -b && vite build` with a
// 499-byte log, while the session sat open waiting for a notification that never came. It ran
// concurrently with a `cargo test` on the same tree, which is the other half of this: two builds
// over one target directory block on the same lock and neither says so. So a stage that exceeds its
// ceiling is KILLED and named, and the recipe refuses to start its build while another cargo/tsc
// job holds this tree (`--ignore-busy-tree` to override, when you know the other job is idle).
//
// `--no-send` is the quota-free shape of the same recipe, and it exists for `pnpm nightly`: build,
// start, spawn a session, reach the composer — then run `resume-composer-probe` WITHOUT `--with-send`
// (the no-quota screen-shape gate) and report the delivery leg as SKIPPED. Booting `claude` costs
// nothing; typing into it does. A SKIP is printed as a SKIP and never counted as a pass.
//
// `--auq` adds the s842 batch-10 step: a two-question AskUserQuestion driven end to end from the
// launcher card, verdicted on the tool_result in Claude Code's own transcript. It is OPT-IN because
// it costs one more model turn; without the flag the recipe says the step was skipped, and a SKIP
// is never a pass.
//
// Exit codes match the rest of e2e/: 0 every step that can run on this OS passed (N/A = cannot
// run here by design, `e2e/verdict.mjs`) · 1 a step failed · 3 nothing
// could run (no evidence, which is NOT a pass).

import { spawn, spawnSync } from "node:child_process";
import { ccProjectSlug } from "./cc-project-slug.mjs";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { IMAGE_PROMPT, composerEmptied, tinyPngBase64, transcriptHasUserText } from "./image-send.mjs";
import { ATTACH_BODY, ATTACH_FILE, ATTACH_PROMPT, transcriptHasAttachedTurn } from "./attach-send.mjs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_PRIMING_ATTEMPTS,
  PRIMING_WAIT_SECONDS,
  LIVE_TURN_WAIT_SECONDS,
  nextPrimingAction,
} from "./startup-question.mjs";
import {
  auditBinaryPath,
  auditBuildCommand,
  auditConfigDir,
  backgroundWindowEnv,
  backgroundWindowHide,
  isWindows,
  mainLauncherPids,
  mainLauncherProcesses,
  ownerLauncherExe,
  ownerLauncherPids,
  pidAlive,
  stopByPid, scratchRoot } from "./audit-instance.mjs";
import { acceptOutcome, probeStepVerdict, stepLabel } from "./verdict.mjs";
import { removeScratchDir, scratchCleanupLine, scratchDirToRemove } from "./scratch-dir.mjs";

const LAUNCHER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const value = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const PORT = Number(value("port", "1446"));
// T1786 (s847): the identity and the paths are the audit instance's own, on BOTH platforms - its
// Tauri identifier decides the config dir (and its single-instance mutex), so nothing here can
// reach the config dir, the token or the window of the launcher the owner is working in.
const CONFIG_DIR = auditConfigDir();
const APP_BIN = auditBinaryPath(LAUNCHER);
// The pids this run must never touch: the owner's own launcher, alive on this machine right now.
const PROTECTED_PIDS = mainLauncherPids();
// T1849 (s850): the survival step watches only the OWNER's launcher, found by its exe path. Every
// `claude-launcher.exe` stays protected from a stop above; but another copy under test (same image
// name, a different exe) closing on its own is not his launcher dying. `--owner-exe` overrides.
const OWNER_EXE = value("owner-exe", null) ?? ownerLauncherExe(LAUNCHER);
const LAUNCHER_PROCS = mainLauncherProcesses();
const OWNER_PIDS = ownerLauncherPids(LAUNCHER_PROCS, OWNER_EXE);
// A throwaway project OUTSIDE /tmp: macOS symlinks /tmp to /private/tmp, Claude Code records the
// resolved path, and the pane then looks for a transcript under a directory that does not exist.
//
// And a FRESH one per run, because `resume-composer-probe` identifies the session by taking the
// NEWEST `.jsonl` in the project's transcript directory. MEASURED: on the second run that directory
// held two transcripts, the probe watched the wrong one, and it reported "the message reached
// claude's own transcript — FAIL" while the marker was sitting in the right file. One project, one
// transcript, no ambiguity to resolve.
const SCRATCH_ROOT = scratchRoot(); // B359: never the main copy's ~/.claude-launcher
const DEFAULT_PROJECT_DIR = join(SCRATCH_ROOT, `accept-project-${process.pid}`);
const PROJECT_DIR = value("dir", DEFAULT_PROJECT_DIR);

const steps = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const NO_SEND = flag("no-send");
const IMAGE_STEP = "text + image send (pasted PNG, reaches the transcript, composer empties)";
const ATTACH_STEP = "text + file send (pasted file, one turn with prompt + path, composer empties)";

// The per-launch control token, declared here because `runStage` passes it to every probe it runs
// and the build stage runs before it exists (it is read off the audit instance in step 3).
let token = null;

function step(name, ok, detail) {
  steps.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

/** A step that did not run. Never a pass, never a fail — it is printed, and it is absent evidence. */
function skip(name, reason) {
  steps.push({ name, ok: null, detail: reason });
  console.log(`SKIP  ${name} — ${reason}`);
}

function die(reason) {
  console.log(`\n✖ accept: nothing could run — ${reason}`);
  process.exit(3);
}

// T1786 (s847): a platform SWITCH, not a darwin guard. The guard that stood here is why every
// batch run on the owner's Windows machine has no e2e line: the recipe exited 3 ("nothing could
// run"), and the only Windows driver left was `smoke.mjs`, which began by killing his launcher.
if (process.platform !== "darwin" && !isWindows()) {
  die(`this recipe has an audit identity for macOS and Windows; ${process.platform} has none yet`);
}
if (PROTECTED_PIDS.length) {
  console.log(
    `· the owner's launcher is running (pid ${PROTECTED_PIDS.join(", ")}) — this run has its own ` +
      `identity, port and config dir, and will stop only the pid it starts`,
  );
}

const MINUTE = 60_000;
const BUILD_TIMEOUT_MS = Number(value("build-timeout-min", "15")) * MINUTE;
const PROBE_TIMEOUT_MS = Number(value("probe-timeout-min", "10")) * MINUTE;

/**
 * Run one stage under a ceiling. Detached, so the timeout kills the whole process GROUP: the hung
 * stage was `pnpm tauri build`, whose real work (tsc, vite, cargo, rustc) runs in grandchildren a
 * SIGTERM to the direct child would leave behind (4 pids were still alive when the L13 run was
 * killed by hand).
 *
 * Returns `{ status, out, timedOut }`. `capture: false` forwards the output to this terminal as it
 * arrives instead of keeping it, which is what a 10-minute build needs — silence for that long is
 * indistinguishable from a hang.
 *
 * NEVER `stdio: "inherit"`, and MEASURED why (s845 L14): a detached child is in its own process
 * group, so the moment this recipe is not the terminal's foreground job — a background shell, an
 * agent harness, a `&` — a child that writes to the inherited TTY takes SIGTTOU and STOPS. That is
 * a hang with no error and no output, which is exactly what the 9-hour L13 run looked like. Piping
 * both streams and relaying them here keeps the log and cannot stop the child.
 */
function runStage(name, cmd, args, { timeoutMs, capture = true, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: LAUNCHER,
      env: { ...process.env, LC_CONTROL_TOKEN: token ?? "", LC_HOOK_PORT: String(PORT), ...env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: !isWindows(),
      // T1786: `pnpm` on Windows is `pnpm.cmd`, and since Node 20's command-injection hardening a
      // `.cmd` cannot be spawned without a shell (EINVAL). Every argument this file passes is a
      // literal it wrote itself — there is no user input on this command line.
      shell: isWindows(),
    });
    let out = "";
    const onChunk = (d) => {
      if (capture) out += d;
      else process.stdout.write(d);
    };
    child.stdout?.on("data", onChunk);
    child.stderr?.on("data", onChunk);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      // T1786: `process.kill(-pid)` is a POSIX process GROUP; Windows has no such thing, and the
      // real work (cargo, rustc, link) runs in grandchildren a bare terminate would leave behind.
      // `taskkill /T` is the tree, scoped to the pid this stage started - never an image name.
      if (isWindows()) {
        spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
        return;
      }
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        try { child.kill("SIGKILL"); } catch { /* already gone */ }
      }
    }, timeoutMs);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, out, timedOut, name });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ status: null, out: `${out}${err}`, timedOut, name });
    });
  });
}

/**
 * Another build holding THIS tree. `ps` alone cannot tell (a bare `cargo build` names no path), so
 * the candidates it finds are resolved to their working directory with `lsof -d cwd`, and only the
 * ones actually sitting in this checkout count. Returns the offending rows, empty when the tree is
 * free.
 */
function buildsHoldingThisTree() {
  // T1786: Windows has no `ps` / `lsof` pair, and `tasklist` cannot say which tree a cargo holds.
  // What it CAN say is that a compiler is running at all — named as a possibility, not as a fact,
  // and `--ignore-busy-tree` remains the override.
  if (isWindows()) {
    const list = spawnSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" });
    const busy = [];
    for (const line of (list.stdout ?? "").split(/\r?\n/)) {
      const m = /^"(cargo|rustc|link|tsc|vite)\.exe","(\d+)"/i.exec(line.trim());
      if (m) busy.push(`pid ${m[2]}: ${m[1]}.exe (on Windows the cwd is not readable from here)`);
    }
    return busy;
  }
  const ps = spawnSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
  const rows = (ps.stdout ?? "").split("\n");
  const busy = [];
  for (const row of rows) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(row);
    if (!m) continue;
    const [, pid, command] = m;
    if (Number(pid) === process.pid) continue;
    if (!/\b(cargo|rustc|tsc|vite|tauri)\b/.test(command)) continue;
    if (command.includes(LAUNCHER)) {
      busy.push(`pid ${pid}: ${command.slice(0, 120)}`);
      continue;
    }
    const lsof = spawnSync("lsof", ["-a", "-p", pid, "-d", "cwd", "-Fn"], { encoding: "utf8" });
    const cwd = /^n(.*)$/m.exec(lsof.stdout ?? "")?.[1] ?? "";
    if (cwd.startsWith(LAUNCHER)) busy.push(`pid ${pid} (cwd ${cwd}): ${command.slice(0, 120)}`);
  }
  return busy;
}

// ---------------------------------------------------------------- 1. the bundle
if (!flag("no-build")) {
  if (!flag("ignore-busy-tree")) {
    const busy = buildsHoldingThisTree();
    if (busy.length) {
      die(
        `another build already holds this tree, so this one would block on its locks ` +
          `(that is how the L13 run sat 9 h in tsc/vite):\n    ${busy.join("\n    ")}\n` +
          `  Wait for it, or pass --ignore-busy-tree if you know it is idle.`,
      );
    }
  }
  const minutes = BUILD_TIMEOUT_MS / MINUTE;
  // T1786: one command per platform, both reading the SAME override file
  // (`e2e/audit-build.json`), so the audit identity cannot drift between them. Windows builds the
  // bare exe (`--no-bundle`): an NSIS/MSI bundle is minutes of extra work and a second failure
  // mode for a binary nobody installs.
  const { cmd, args, env: buildEnv } = auditBuildCommand(LAUNCHER);
  // T1786 attempt 2: the target directory is printed, because it is the whole fix - a build that
  // writes anywhere near `target/release/claude-launcher.exe` is the rejected one.
  console.log(
    `· building the audit binary (${cmd} ${args.join(" ")}, CARGO_TARGET_DIR=${buildEnv.CARGO_TARGET_DIR}, ` +
      `ceiling ${minutes} min) …`,
  );
  const buildStartedAt = Date.now();
  const build = await runStage(`build: ${cmd} ${args.join(" ")}`, cmd, args, {
    timeoutMs: BUILD_TIMEOUT_MS,
    capture: false,
    env: buildEnv,
  });
  console.log(`· audit build took ${Math.round((Date.now() - buildStartedAt) / 1000)} s`);
  if (build.timedOut) die(`stage "${build.name}" exceeded its ${minutes} min ceiling and was killed`);
  if (build.status !== 0) die(`tauri build exited ${build.status}`);
}
if (!existsSync(APP_BIN)) die(`no audit bundle at ${APP_BIN} (drop --no-build)`);
// The path IS the evidence for T1786 attempt 2: never `target/release/claude-launcher.exe`.
step("audit binary present (own target dir)", true, APP_BIN);

// ---------------------------------------------------------------- 2. a throwaway project
mkdirSync(PROJECT_DIR, { recursive: true });
writeFileSync(join(PROJECT_DIR, "README.md"), "acceptance project\n");
step("throwaway project", true, PROJECT_DIR);

// The audit instance's own agent registry — one agent, pointing at that project.
mkdirSync(CONFIG_DIR, { recursive: true });
// s842 — which PTY host the audit instance runs on. Batch 10 measured the AUQ card end to end on
// the DIRECT host and left "tmux-hosted AUQ end to end" unverified, with no way to ask for it: the
// host is a top-level key in this very file and nothing could set it. `--pty-host tmux` does.
const PTY_HOST = value("pty-host", null);
if (PTY_HOST && !["direct", "tmux", "host"].includes(PTY_HOST)) die(`--pty-host takes direct|tmux|host, not ${PTY_HOST}`);
writeFileSync(
  join(CONFIG_DIR, "agents-config.yaml"),
  [
    ...(PTY_HOST ? [`pty_host: ${PTY_HOST}`, ""] : []),
    "agents:",
    "  - id: accept",
    "    label: Accept",
    `    working_dir: ${PROJECT_DIR}`,
    "    locked: false",
    "    default_model: haiku-4-5",
    '    default_permission: "on"',
    "    default_effort: auto",
    "",
  ].join("\n"),
);
// T1819 (s853): no key = the PLATFORM default (sessions.rs `default_pty_host`): the session host on
// Windows, direct elsewhere. On Windows the host can still fall back to direct: MEASURED, an audit
// instance started from a shell under a session-hosted `claude` inherits a job that forbids
// breakaway (the launcher logs "session host is not available ... using direct").
// `survival-probe.mjs --mode host` starts its instance through WMI for exactly that reason.
step(
  "pty host",
  true,
  PTY_HOST ??
    (isWindows()
      ? "no key: the Windows default (host; direct if this shell's job forbids breakaway, see the launcher log)"
      : "direct (the launcher's default)"),
);

// ---------------------------------------------------------------- 3. start it
const tokenPath = join(CONFIG_DIR, `control-token-${PORT}`);
rmSync(tokenPath, { force: true });
const app = spawn(APP_BIN, ["--audit-driver"], {
  windowsHide: backgroundWindowHide(),
  env: { ...process.env, ...backgroundWindowEnv(), LC_HOOK_PORT: String(PORT), LC_AUDIT_DRIVER: "1" },
  stdio: "ignore",
  detached: true,
});
app.unref();

const stop = () => {
  if (flag("keep")) {
    console.log(`\n· --keep: the audit instance stays up on ${PORT} (pid ${app.pid})`);
    return;
  }
  // T1786 — the only stop this recipe owns: BY PID, the one it started, with the owner's launcher
  // pids passed in as protected. There is no by-image-name stop anywhere in this file.
  const verdict = stopByPid(app.pid, { guardPids: PROTECTED_PIDS });
  console.log(`· audit instance stopped — ${verdict.reason}`);
};

for (let i = 0; i < 30; i++) {
  await sleep(1000);
  if (existsSync(tokenPath)) {
    token = readFileSync(tokenPath, "utf8").trim();
    break;
  }
}
if (!token) {
  stop();
  die(`no control token at ${tokenPath} after 30 s — the instance did not bind port ${PORT}`);
}
step("audit instance up, token read", true, `port ${PORT}`);

const ui = async (path, body) => {
  const res = await fetch(`http://localhost:${PORT}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "X-Launcher-Token": token, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.json();
};

/** The newest `.jsonl` in `dir` (this run's project holds one session), or null. */
function newestJsonl(dir) {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => ({ path: join(dir, f), at: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  return files[0]?.path ?? null;
}

/** 5a — returns `[ok, detail]` for the text + image step. */
async function imageSend(projDir) {
  const COMPOSER = "[data-testid=composer]";
  const CHIP = "[data-testid=attachment-chip]";
  // Let the previous turn finish, so the send is not typed into a busy composer.
  await sleep(5000);
  const pasted = await ui("/ui/paste", { selector: COMPOSER, imageBase64: tinyPngBase64() });
  if (pasted?.ok === false || !pasted?.handled) {
    return [false, `the composer did not take the pasted image: ${JSON.stringify(pasted).slice(0, 160)}`];
  }
  let chip = false;
  for (let i = 0; i < 10 && !chip; i++) {
    await sleep(1000);
    chip = Boolean((await ui("/ui/query", { selector: CHIP }))?.matches);
  }
  if (!chip) return [false, "no attachment chip within 10 s of the paste"];
  await ui("/ui/type", { selector: COMPOSER, text: IMAGE_PROMPT });
  await sleep(300);
  await ui("/ui/key", { selector: COMPOSER, key: "Enter" });
  let reached = false;
  let emptied = false;
  for (let i = 0; i < 60 && !(reached && emptied); i++) {
    await sleep(1000);
    if (!reached) {
      const tr = newestJsonl(projDir);
      reached = Boolean(tr) && transcriptHasUserText(readFileSync(tr, "utf8"), IMAGE_PROMPT);
    }
    if (!emptied) {
      emptied = composerEmptied(await ui("/ui/query", { selector: COMPOSER }), await ui("/ui/query", { selector: CHIP }));
    }
  }
  return [
    reached && emptied,
    `transcript ${reached ? "has the user turn" : "has NO user turn with the prompt"} · composer ` +
      `${emptied ? "emptied (no text, no chip)" : "did NOT empty"} within 60 s`,
  ];
}

/** 5c — returns `[ok, detail]` for the text + file step (T1874). */
async function attachSend(projDir) {
  const COMPOSER = "[data-testid=composer]";
  const CHIP = "[data-testid=attachment-chip]";
  await sleep(5000);
  const file = join(PROJECT_DIR, ATTACH_FILE);
  writeFileSync(file, ATTACH_BODY);
  const pasted = await ui("/ui/paste", { selector: COMPOSER, paths: [file] });
  if (pasted?.ok === false || !pasted?.handled) {
    return [false, `the composer did not take the pasted file: ${JSON.stringify(pasted).slice(0, 160)}`];
  }
  let chip = false;
  for (let i = 0; i < 10 && !chip; i++) {
    await sleep(1000);
    chip = Boolean((await ui("/ui/query", { selector: CHIP }))?.matches);
  }
  if (!chip) return [false, "no attachment chip within 10 s of the file paste (the Ctrl+V symptom)"];
  await ui("/ui/type", { selector: COMPOSER, text: ATTACH_PROMPT });
  await sleep(300);
  await ui("/ui/key", { selector: COMPOSER, key: "Enter" });
  let reached = false;
  let emptied = false;
  for (let i = 0; i < 60 && !(reached && emptied); i++) {
    await sleep(1000);
    if (!reached) {
      const tr = newestJsonl(projDir);
      reached = Boolean(tr) && transcriptHasAttachedTurn(readFileSync(tr, "utf8"), ATTACH_PROMPT, ATTACH_FILE);
    }
    if (!emptied) {
      emptied = composerEmptied(await ui("/ui/query", { selector: COMPOSER }), await ui("/ui/query", { selector: CHIP }));
    }
  }
  return [
    reached && emptied,
    `transcript ${reached ? "has one user turn with the prompt and the path" : "has NO user turn with both the prompt and the path (stuck or dropped)"} · composer ` +
      `${emptied ? "emptied (no text, no chip)" : "did NOT empty"} within 60 s · the + picker leg is not drivable over CDP`,
  ];
}

try {
  const health = await ui("/ui/health");
  step("driver armed", health.driver === "armed", JSON.stringify(health.verbs ?? health));

  // ------------------------------------------------------------ 4. a real session
  //
  // T1786 (measured on Windows, 2026-09-20 12:22): the click used to fire ONCE, the instant the
  // driver answered `armed` — and the sidebar builds its agent rows after an async load of the
  // registry and the YAML overlay, so `[data-agent-id=accept]` answered `NOT_FOUND` and the whole
  // run reported "session spawned FAIL — none appeared in 40 s" about a launcher that was
  // perfectly healthy (the same click, sent a second later, spawned the session). A driver that
  // races the app's own first paint measures the race, not the app.
  const AGENT_SELECTOR = "[data-agent-id=accept]";
  let rowSeen = false;
  for (let i = 0; i < 30 && !rowSeen; i++) {
    const q = await ui("/ui/query", { selector: AGENT_SELECTOR });
    rowSeen = Boolean(q?.matches);
    if (!rowSeen) await sleep(1000);
  }
  step("agent row rendered", rowSeen, rowSeen ? AGENT_SELECTOR : `${AGENT_SELECTOR} never appeared in 30 s`);
  let session = null;
  for (let i = 0; i < 40 && !session; i++) {
    // Re-clicked while nothing has spawned: a click that lands during a re-render is swallowed,
    // and the launcher opens one pane per agent, so a second click on an agent that already has
    // a session is a no-op rather than a second session.
    if (i % 5 === 0) await ui("/ui/click", { selector: AGENT_SELECTOR });
    await sleep(1000);
    const list = await ui("/orchestrator/sessions");
    if (Array.isArray(list) && list.length) session = list[list.length - 1];
  }
  step("session spawned", !!session, session ? session.session_id : "none appeared in 40 s");

  // The composer only exists once Claude Code is past its own start-up screens.
  let composer = null;
  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    const q = await ui("/ui/query", { selector: "[data-testid=composer]" });
    if (q.matches) {
      composer = q;
      break;
    }
  }
  step("composer reachable", !!composer, composer ? "" : "no composer in 40 s (a start-up dialog?)");

  // Claude Code writes `~/.claude/projects/<slug>/<uuid>.jsonl` lazily — the directory does not
  // exist until the session has something to record. `resume-composer-probe` resolves that path
  // ONCE and gives up if it is missing, so running it too early produces a red that says "the
  // message never reached the transcript" about a message that did. (Measured: the marker
  // `e2e-resume-probe <ts>` was in the file while the probe reported the failure.) Wait for the
  // directory first, and say so rather than letting a timing artefact read as a defect.
  //
  // It is a chicken-and-egg: Claude Code creates the directory only once the session has something
  // to record, and the probe needs it to exist before it sends. So the session is PRIMED with one
  // trivial message through the driver — the same channel the probe uses — and the directory
  // follows. That is one short model turn on top of the probe's own, and it is what makes the
  // remaining steps measure the launcher instead of the ordering.
  const slug = ccProjectSlug(PROJECT_DIR);
  const projDir = join(homedir(), ".claude", "projects", slug);
  if (NO_SEND) {
    // Nothing is typed, so no transcript directory is ever created and the delivery leg has no
    // ground to stand on. What CAN still be proven without spending a turn is the screen-shape
    // contract the readiness gate depends on — that is the probe's default mode.
    skip("transcript directory exists", "--no-send: nothing was typed, so Claude Code wrote no transcript");
    console.log("· resume-composer (no-quota shape gate) …");
    const probe = await runStage("resume-composer (no send)", "node", ["e2e/resume-composer-probe.mjs"], {
      timeoutMs: PROBE_TIMEOUT_MS,
    });
    const out = probe.out;
    process.stdout.write(out);
    const verdict = /^\s*PASS\b/m.test(out) && !/^\s*FAIL\b/m.test(out);
    // Without a send the probe's delivery leg is a SKIP by design of this mode, so only PASS/FAIL
    // decide here; its N/A rows (T1856 row 6) are named in the detail.
    const { na } = probeStepVerdict({ status: probe.status, out });
    step(
      "resume-composer (screen shapes, no send)",
      probe.status === 0 && verdict && !probe.timedOut,
      probe.timedOut
        ? `stage "${probe.name}" exceeded its ${PROBE_TIMEOUT_MS / MINUTE} min ceiling and was killed`
        : `exit=${probe.status}` + (na.length ? ` · ${na.length} step(s) N/A on this OS: ${na.join("; ")}` : ""),
    );
    skip("resume-composer --with-send", "--no-send: the owner's quota was not spent, so DELIVERY IS UNPROVEN on this run");
    skip("auq-submit (two-question card, Submit from the card)", "--no-send implies no --auq");
    if (flag("image")) skip(IMAGE_STEP, "--no-send implies no --image");
    if (flag("attach")) skip(ATTACH_STEP, "--no-send implies no --attach");
  } else {
  // L13 point 3 — the priming send is RETRIED while the launcher says it is holding it for Claude
  // Code's own start-up question. On a FRESH dir that question always exists (measured: the
  // workspace-trust dialog is painted 0.22 s after spawn under CC 2.1.273), the launcher answers it
  // itself within its confirm window, and the old recipe typed before that and never tried again.
  // Rationale, the measurement and the policy: `e2e/startup-question.mjs`.
  let transcriptDir = false;
  let primingAttempts = 0;
  let lastPaneText = "";
  for (let attempt = 1; attempt <= MAX_PRIMING_ATTEMPTS && !transcriptDir; attempt++) {
    primingAttempts = attempt;
    await ui("/ui/type", { selector: "[data-testid=composer]", text: "say ok" });
    await sleep(300);
    await ui("/ui/key", { selector: "[data-testid=composer]", key: "Enter" });
    for (let i = 0; i < PRIMING_WAIT_SECONDS; i++) {
      if (existsSync(projDir)) {
        transcriptDir = true;
        break;
      }
      await sleep(1000);
    }
    if (transcriptDir) break;
    const pane = await ui("/ui/query", { selector: ".lc-pane" });
    lastPaneText = typeof pane?.text === "string" ? pane.text : "";
    const action = nextPrimingAction({ transcriptDirExists: false, paneText: lastPaneText, attempt });
    console.log(
      `· priming attempt ${attempt}: no transcript yet — ${action}` +
        (action === "retry" ? " (the launcher is holding the send for the start-up question)" : ""),
    );
    if (action === "wait") {
      for (let i = 0; i < LIVE_TURN_WAIT_SECONDS; i++) {
        if (existsSync(projDir)) {
          transcriptDir = true;
          break;
        }
        await sleep(1000);
      }
      console.log(`· primed turn was running: transcript ${transcriptDir ? "appeared" : `still missing after ${LIVE_TURN_WAIT_SECONDS} s more`}`);
      break;
    }
    if (action !== "retry") break;
    await sleep(3000);
  }
  step(
    "start-up question answered (fresh dir)",
    transcriptDir,
    transcriptDir
      ? `the priming send landed on attempt ${primingAttempts}`
      : `still refused after ${primingAttempts} attempts — pane said: ${lastPaneText.slice(0, 300) || "(nothing readable)"}`,
  );
  // Let the priming turn finish, so the probe's own send is not typed into a busy composer.
  if (transcriptDir) await sleep(5000);
  step("transcript directory exists", transcriptDir, transcriptDir ? projDir : `${projDir} — never appeared`);

  // ------------------------------------------------------------ 5. the probe, with a real send
  if (session && composer && transcriptDir) {
    console.log("· resume-composer --with-send …");
    const probe = await runStage(
      "resume-composer --with-send",
      "node",
      ["e2e/resume-composer-probe.mjs", "--with-send", "--dir", PROJECT_DIR],
      { timeoutMs: PROBE_TIMEOUT_MS },
    );
    const out = probe.out;
    process.stdout.write(out);
    // A probe that exits 0 without a verdict line is INCONCLUSIVE (e2e/README: the pgrep scar), and
    // a SKIP is not a PASS. An N/A row (a step this OS cannot run by design, T1856 row 6) is
    // neither: it is named in the detail and does not fail the step. The rule is `probeStepVerdict`.
    const v = probeStepVerdict({ status: probe.status, out, timedOut: probe.timedOut });
    step(
      "resume-composer --with-send",
      v.ok,
      probe.timedOut
        ? `stage "${probe.name}" exceeded its ${PROBE_TIMEOUT_MS / MINUTE} min ceiling and was killed`
        : v.detail,
    );
  }
  // ------------------------------------------------------------ 5a. text + image (T1855)
  // The defect: a message with an image was typed into Claude Code and never submitted. Pasted
  // the way a screenshot is (the driver's `paste` verb feeds the composer's own onPaste), sent,
  // and judged where it cannot lie: the transcript, and the composer emptying.
  if (flag("image")) {
    if (session && composer && transcriptDir) {
      console.log("· text + image send …");
      step(IMAGE_STEP, ...(await imageSend(projDir)));
    } else {
      step(IMAGE_STEP, false, "no session/composer/transcript to drive — nothing was proven");
    }
  } else {
    console.log("\n· text + image SKIPPED (pass --image to spend one model turn on it) — a SKIP is not a PASS");
  }
  // ------------------------------------------------------------ 5c. text + file (T1874)
  // The defect: Ctrl+V of a file did nothing, and a message with a file attachment showed as sent
  // while it sat unsubmitted in Claude Code's input. Judged on the transcript and the composer.
  if (flag("attach")) {
    if (session && composer && transcriptDir) {
      console.log("· text + file send …");
      step(ATTACH_STEP, ...(await attachSend(projDir)));
    } else {
      step(ATTACH_STEP, false, "no session/composer/transcript to drive — nothing was proven");
    }
  } else {
    console.log("\n· text + file SKIPPED (pass --attach to spend one model turn on it) — a SKIP is not a PASS");
  }
  // ------------------------------------------------------------ 5b. the AskUserQuestion card
  // s842 batch 10. Opt-in: one more model turn. The step the owner's "these hangs are a tragic
  // bug" is about — a multi-question card answered and SUBMITTED without a terminal next to it.
  if (flag("auq")) {
    if (session && composer && transcriptDir) {
      console.log("· auq-submit …");
      const auq = await runStage(
        "auq-submit",
        "node",
        ["e2e/auq-submit-probe.mjs", "--port", String(PORT), "--dir", PROJECT_DIR],
        { timeoutMs: PROBE_TIMEOUT_MS },
      );
      const out = auq.out;
      process.stdout.write(out);
      // Same verdict rule as the probe above: the exit code alone is not evidence (the e2e README's
      // pgrep scar), so the probe's own verdict line has to be there.
      const passed = /^\u2713 auq-submit/m.test(out);
      step(
        "auq-submit (two-question card, Submit from the card)",
        auq.status === 0 && passed && !auq.timedOut,
        auq.timedOut
          ? `stage "${auq.name}" exceeded its ${PROBE_TIMEOUT_MS / MINUTE} min ceiling and was killed`
          : `exit=${auq.status}`,
      );
    } else {
      step("auq-submit (two-question card, Submit from the card)", false, "no session/composer/transcript to drive — nothing was proven");
    }
  } else {
    console.log("\n· auq-submit SKIPPED (pass --auq to spend one model turn on it) — a SKIP is not a PASS");
  }
  }
} finally {
  stop();
  // T1856 row 11: the throwaway project this run created goes with it (never a --dir, never --keep).
  const own = scratchDirToRemove({ dir: PROJECT_DIR, defaultDir: DEFAULT_PROJECT_DIR, keep: flag("keep") });
  // A lock left by a just-stopped process is a warning, never a crash or a changed exit code.
  const cleanup = removeScratchDir(own, SCRATCH_ROOT);
  if (cleanup.removed) console.log(`· removed the throwaway project ${own}`);
  else if (scratchCleanupLine(cleanup)) console.log(scratchCleanupLine(cleanup));
}

// ---------------------------------------------------------------- 6. the note's lines
console.log("\n— acceptance lines —");
for (const s of steps)
  console.log(`${stepLabel(s.ok)}  ${s.name}${s.detail ? ` — ${s.detail}` : ""}`);
// T1786 — the evidence that makes a Windows run readable: the owner's launcher, before and after.
// A run that "passed" with his launcher gone is the false green this whole task exists to prevent.
// T1849: only the owner's pids (by exe path) decide the step; other copies are named, not judged.
const otherLaunchers = LAUNCHER_PROCS.filter((p) => !OWNER_PIDS.includes(p.pid));
if (otherLaunchers.length) {
  console.log(
    `other claude-launcher processes at start (not the owner's exe ${OWNER_EXE ?? "?"}), not watched: ` +
      otherLaunchers.map((p) => `pid ${p.pid} (${p.exe})`).join(", "),
  );
}
if (OWNER_PIDS.length) {
  const alive = OWNER_PIDS.filter((pid) => pidAlive(pid));
  console.log(
    `owner's launcher pids (exe ${OWNER_EXE ?? "unknown - every launcher watched"}): started with ` +
      `[${OWNER_PIDS.join(", ")}], still alive [${alive.join(", ") || "NONE"}]`,
  );
  step(
    "the owner's launcher survived this run",
    alive.length === OWNER_PIDS.length,
    alive.length === OWNER_PIDS.length
      ? `pid ${alive.join(", ")} alive before and after`
      : "a pid this run must never touch is gone",
  );
}
const outcome = acceptOutcome(steps);
console.log(`\n${outcome.line}`);
process.exit(outcome.exitCode);
