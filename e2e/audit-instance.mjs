// T1786 (s847) — the audit instance's identity, and the two rules that keep it away from the
// owner's launcher.
//
// WHY THIS FILE EXISTS. The acceptance recipe (`accept.mjs`) drove a macOS `.app` and hard-exited
// on every other platform, so on the owner's Windows machine the only driver was `smoke.mjs` —
// which began with `taskkill /IM claude-launcher.exe /F`, i.e. it killed HIS running launcher and
// then pointed at HIS config dir. On 2026-09-20 his launcher was pid 25604 and the acceptant
// refused to run, which is why every Windows batch since has no e2e line.
//
// The two rules, as code rather than as a warning in a comment:
//
//   1. AN E2E SCRIPT MAY STOP ONLY THE PROCESS IT STARTED. `stopByPid` takes a pid the caller
//      holds; there is no by-image-name stop in this module at all.
//   2. AN AUDIT INSTANCE IS A SEPARATE IDENTITY. Its own Tauri identifier (so its own config dir
//      and its own single-instance mutex — measured: tauri-plugin-single-instance 2.4.3 keys its
//      mutex/window on `app.config().identifier`, so a different identifier is a genuinely
//      independent app rather than a second launch handing its argv to his instance), its own
//      binary name, its own port.

import { spawnSync } from "node:child_process";
import { readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { appConfigDir } from "./control-token.mjs";

export const AUDIT_IDENTIFIER = "com.ptarkowski.mizar-audit";
export const AUDIT_PRODUCT = "Mizar Audit";
/** The Windows binary name (`mainBinaryName` in the build override) — never `claude-launcher`. */
export const AUDIT_BIN = "claude-launcher-audit";
/** The image name of the owner's OWN launcher. Nothing here may ever stop it. */
export const MAIN_IMAGE = "claude-launcher.exe";

export const isWindows = () => process.platform === "win32";
export const isMac = () => process.platform === "darwin";

/**
 * T1900 (s853) — the audit window never pops up over the owner's work. Two halves, both on by
 * default and both turned off by `--show` on the probe's command line:
 *
 *  - `backgroundWindowEnv()` goes into the spawn's env: the launcher then creates its window
 *    unfocused and shows it off-screen without activation (`src-tauri/src/background_window.rs`).
 *    With `--show` the value is "", which also overrides an inherited "1".
 *  - `backgroundWindowHide()` is the spawn's `windowsHide`: STARTUPINFO SW_HIDE. The launcher's
 *    startup `AllocConsole` (the T254 hidden console) honours it; without it the console was
 *    created visible and kept the foreground for the whole run (measured: ~3 s, title = exe path).
 */
export const BACKGROUND_WINDOW_ENV = "CLAUDE_LAUNCHER_BACKGROUND_WINDOW";

export function backgroundWindowEnv(argv = process.argv) {
  return { [BACKGROUND_WINDOW_ENV]: argv.includes("--show") ? "" : "1" };
}

export function backgroundWindowHide(argv = process.argv) {
  return !argv.includes("--show");
}

/** Where this audit instance keeps its config, token and agent registry. Never the main dir. */
export function auditConfigDir() {
  return appConfigDir(AUDIT_IDENTIFIER);
}

/** The shipped identifier (`tauri.conf.json`), whose twin the audit identity is. */
export const SHIPPED_IDENTIFIER = "com.ptarkowski.mizar";
/** The twin's suffix (`AUDIT_SUFFIX` in `src-tauri/src/identifier_migration.rs`). */
export const AUDIT_SUFFIX = "-audit";

/**
 * B340: what an identity adds to the launcher's home-folder state dir and tmux socket name
 * (`claude-launcher`). Mirrors `instance_suffix` in `src-tauri/src/app_identity.rs` (the test pins
 * the two together): the shipped identity adds nothing, its audit twin `-audit`.
 */
export function instanceSuffix(identifier) {
  if (identifier === SHIPPED_IDENTIFIER) return "";
  if (identifier === `${SHIPPED_IDENTIFIER}${AUDIT_SUFFIX}`) return AUDIT_SUFFIX;
  return `-${identifier.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 96)}`;
}

/**
 * B340: the audit twin's home-folder state (captures, statusline readings, quota cache, perf
 * snapshots, tmux config): `~/.claude-launcher-audit`, never the main copy's `~/.claude-launcher`.
 */
export function auditStateDir(home = homedir()) {
  return join(home, `.claude-launcher${instanceSuffix(AUDIT_IDENTIFIER)}`);
}

/**
 * B359: where e2e probes and the QA run put their throwaway project folders:
 * `~/.claude-launcher-audit/scratch`, never the main copy's `~/.claude-launcher`. Each caller makes
 * its own subfolder (`mkdirSync(..., { recursive: true })` creates this root too).
 */
export function scratchRoot(home = homedir()) {
  return join(auditStateDir(home), "scratch");
}

const running = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM"; // someone else's process: alive
  }
};

/**
 * Removes the project folders of runs that ended without cleaning up: a session still held the folder
 * then (EPERM, 2026-12-12), and nobody came back for it. Only folders a run named after its own pid
 * (`qa-run-<pid>`, `accept-project-<pid>`), that pid gone, and three days old - `--keep` leaves one on
 * purpose, to look at. One still held is left for the next run. Answers the names it removed.
 */
export function sweepScratch(root = scratchRoot(), { now = Date.now(), alive = running, days = 3 } = {}) {
  let names = [];
  try {
    names = readdirSync(root);
  } catch {
    return []; // no run yet
  }
  return names.filter((name) => {
    const pid = Number(/^(?:qa-run|accept-project)-(\d+)$/.exec(name)?.[1]);
    const dir = join(root, name);
    try {
      if (!pid || alive(pid) || now - statSync(dir).mtimeMs < days * 86_400_000) return false;
      rmSync(dir, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  });
}

/** B340: the tmux socket the audit twin hosts its sessions on: `claude-launcher-audit`. */
export function auditTmuxSocket() {
  return `claude-launcher${instanceSuffix(AUDIT_IDENTIFIER)}`;
}

/**
 * The path of the audit binary the build produces on this platform.
 *
 * macOS keeps the bundle layout the recipe has always used; Windows builds the plain exe with
 * `--no-bundle` (an NSIS/MSI bundle is minutes of extra work and a second failure mode for a
 * binary nobody installs).
 */
/**
 * T1786 attempt 2 (acceptant, s847) — THE AUDIT BUILD GETS ITS OWN TARGET DIRECTORY.
 *
 * The rejected attempt overrode Tauri's `identifier` / `productName` / `mainBinaryName`, which
 * renames the BUNDLE but not the Cargo package: cargo still links `target/release/
 * claude-launcher.exe` first and only then does Tauri copy it under the audit name. On the
 * owner's machine that file IS his running launcher (measured: `(Get-Process -Id 25604).Path` =
 * `tools/claude-launcher/src-tauri/target/release/claude-launcher.exe`), and Windows refuses to
 * replace a running exe — `failed to remove file … Access is denied. (os error 5)`. My own gate
 * passed only because a worktree has its own `target/`.
 *
 * `CARGO_TARGET_DIR=src-tauri/target/audit` moves every artefact of the audit build, the linked
 * `claude-launcher.exe` included, into a directory his launcher can never be running from. It is
 * the fix "by construction" the card asked for: no ordering, no timing, no "close it first".
 */
export const AUDIT_TARGET_SUBDIR = join("src-tauri", "target", "audit");

export function auditTargetDir(launcherDir) {
  return join(launcherDir, AUDIT_TARGET_SUBDIR);
}

export function auditBinaryPath(launcherDir) {
  if (isWindows()) {
    return join(auditTargetDir(launcherDir), "release", `${AUDIT_BIN}.exe`);
  }
  return join(
    auditTargetDir(launcherDir),
    "release/bundle/macos",
    `${AUDIT_PRODUCT}.app/Contents/MacOS/claude-launcher`,
  );
}

/**
 * The build command for the audit identity. The override lives in `e2e/audit-build.json` so the
 * same file is readable by a human and cannot drift between the two platforms.
 */
export function auditBuildCommand(launcherDir) {
  // `env` rides with the command: CARGO_TARGET_DIR is what keeps this build out of the directory
  // the owner's launcher is running from (see `auditBinaryPath`).
  //
  // ABSOLUTE, learned the hard way: the Tauri CLI runs cargo with cwd = `src-tauri`, so a
  // RELATIVE value lands one level too deep (`src-tauri/src-tauri/target/audit`) — the first
  // build of this fix put the exe exactly there. An absolute path cannot be re-anchored.
  const env = {
    CARGO_TARGET_DIR: launcherDir ? auditTargetDir(launcherDir) : AUDIT_TARGET_SUBDIR,
  };
  if (isWindows()) {
    return {
      cmd: "pnpm.cmd",
      args: ["tauri", "build", "--no-bundle", "-c", "e2e/audit-build.json"],
      env,
    };
  }
  // 2026-10-26: `--bundles app` - the default bundles also build a DMG, whose script drives Finder
  // by AppleScript; run from an agent that is an Automation prompt nobody answers, and the build
  // fails at the DMG after the .app is done.
  return {
    cmd: "nice",
    args: ["-n", "19", "pnpm", "tauri", "build", "--bundles", "app", "-c", "e2e/audit-build.json"],
    env,
  };
}

/**
 * Every live pid of the owner's MAIN launcher. Used to refuse, never to kill.
 *
 * Windows only (the image name is a Windows one); elsewhere it answers "none", because the macOS
 * recipe has always been safe by construction — it runs a differently-identified `.app`.
 */
export function mainLauncherPids(runner = spawnSync) {
  if (!isWindows()) return [];
  const out = runner("tasklist", ["/FI", `IMAGENAME eq ${MAIN_IMAGE}`, "/FO", "CSV", "/NH"], {
    encoding: "utf8",
  });
  return parseTasklistPids(out?.stdout ?? "");
}

/** The pids in a `tasklist /FO CSV /NH` answer. An "INFO: No tasks" answer is zero pids. */
export function parseTasklistPids(stdout) {
  const pids = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^"[^"]*","(\d+)"/.exec(line.trim());
    if (m) pids.push(Number(m[1]));
  }
  return pids;
}

/**
 * T1849 (s850) — every live `claude-launcher.exe` WITH its exe path. The image name alone cannot
 * tell the owner's launcher from another copy (a fresh-clone build under test has the same name):
 * a parallel stranger-test instance closing mid-run read as "the owner's launcher is gone".
 * `exe: null` = Windows would not say (e.g. an elevated process) - unknown, never "not his".
 */
export function mainLauncherProcesses(runner = spawnSync) {
  if (!isWindows()) return [];
  const ps =
    `Get-CimInstance Win32_Process -Filter "Name='${MAIN_IMAGE}'" | ` +
    "Select-Object ProcessId,ExecutablePath | ConvertTo-Csv -NoTypeInformation";
  const out = runner("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8" });
  return parseProcessCsv(out?.stdout ?? "");
}

/** The `{ pid, exe }` rows of a `ProcessId,ExecutablePath` CSV (header line skipped). */
export function parseProcessCsv(stdout) {
  const rows = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^"(\d+)","([^"]*)"$/.exec(line.trim());
    if (m) rows.push({ pid: Number(m[1]), exe: m[2] || null });
  }
  return rows;
}

const samePath = (a, b) =>
  a.replace(/\\/g, "/").toLowerCase() === b.replace(/\\/g, "/").toLowerCase();

/**
 * The pids that are (or may be) the owner's launcher: the ones running from `ownerExe`, plus any
 * whose exe could not be read. With no known `ownerExe`, every launcher is watched - the old
 * answer, conservative and noisy, never silently narrower.
 */
export function ownerLauncherPids(processes, ownerExe) {
  return processes
    .filter((p) => !ownerExe || p.exe === null || samePath(p.exe, ownerExe))
    .map((p) => p.pid);
}

/**
 * The exe the owner's launcher runs from: `CLAUDE_LAUNCHER_OWNER_EXE` when set, else the release
 * build in the repository's MAIN checkout (measured T1786: his launcher runs from
 * `<main checkout>/tools/claude-launcher/src-tauri/target/release/claude-launcher.exe`). Resolved
 * through git so a worktree run points at the main checkout, not at its own `target/`. `null` =
 * not resolvable (no git) - the caller then watches every launcher.
 */
export function ownerLauncherExe(launcherDir, { runner = spawnSync, env = process.env } = {}) {
  if (env.CLAUDE_LAUNCHER_OWNER_EXE) return env.CLAUDE_LAUNCHER_OWNER_EXE;
  const git = (...args) => {
    const r = runner("git", ["-C", launcherDir, "rev-parse", ...args], { encoding: "utf8" });
    return r?.status === 0 ? (r.stdout ?? "").trim() : "";
  };
  const top = git("--show-toplevel");
  const commonDir = git("--path-format=absolute", "--git-common-dir");
  if (!top || !commonDir) return null;
  const rel = relative(top, launcherDir);
  return join(dirname(commonDir), rel, "src-tauri", "target", "release", MAIN_IMAGE);
}

/** Is this pid alive? `process.kill(pid, 0)` asks without sending anything. */
export function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stop ONE process, by the pid the caller started. On Windows the whole tree goes (a Tauri app
 * owns WebView2 children that outlive a bare terminate); on POSIX a SIGTERM to the pid.
 *
 * Refuses a pid it was not given, and — the rule this module exists for — refuses any pid that
 * belongs to a launcher this script did not start: `guardPids` is the caller's own list of pids to
 * protect (the owner's running launcher).
 */
export function stopByPid(pid, { guardPids = [], runner = spawnSync, kill = (p, sig) => process.kill(p, sig) } = {}) {
  if (!pid) return { stopped: false, reason: "no pid — nothing was started" };
  if (guardPids.includes(pid)) {
    return { stopped: false, reason: `refused: pid ${pid} is a protected process, not ours` };
  }
  if (isWindows()) {
    const r = runner("taskkill", ["/PID", String(pid), "/T", "/F"], { encoding: "utf8" });
    // 128 = "there is no running instance of the task": it had already exited (a Tauri app that
    // closed its own window). Gone is the outcome this asked for, so it is a stop, not a failure.
    const gone = r?.status === 0 || r?.status === 128 || !pidAlive(pid);
    return {
      stopped: gone,
      reason:
        `taskkill /PID ${pid} /T /F exited ${r?.status}` +
        (r?.status === 128 ? " (already gone)" : ""),
    };
  }
  try {
    kill(pid, "SIGTERM");
    return { stopped: true, reason: `SIGTERM ${pid}` };
  } catch (e) {
    return { stopped: false, reason: `SIGTERM ${pid} failed: ${e}` };
  }
}
