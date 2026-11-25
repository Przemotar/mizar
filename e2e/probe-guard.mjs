// T1786 attempt 2 (acceptant, s847) — the rule, for every probe that starts a launcher.
//
// `close-guard-probe`, `lifecycle-probe` and `scroll-probe` each ran
// `taskkill /IM claude-launcher.exe /F` unconditionally — the same line that made `smoke.mjs`
// unusable while the owner works (his launcher was pid 25604 on the day this was written). An
// e2e script may stop only the process it started; a launcher it did not start is a reason to
// refuse, not to kill.
//
// One module rather than three copies: the next probe that spawns a launcher imports these two
// functions and cannot get the rule wrong by hand.

import { mainLauncherPids, stopByPid } from "./audit-instance.mjs";

let startedPid = null;

/** Remember the pid this probe spawned — the ONLY pid it may ever stop. */
export function rememberStartedPid(pid) {
  startedPid = pid ?? null;
  return startedPid;
}

/**
 * Refuse (exit 3 = nothing ran, never a pass) when a launcher this probe did not start is live.
 * These probes drive the MAIN config dir and the main exe, so running them beside his launcher
 * would reach into it even if nothing were killed.
 */
export function refuseIfLauncherLive(probeName) {
  const live = mainLauncherPids();
  if (live.length === 0) return;
  console.error(
    `✖ ${probeName}: a launcher is already running (pid ${live.join(", ")}) and this probe ` +
      `will NOT stop a process it did not start.\n` +
      `  Use the audit recipe instead: node e2e/accept.mjs --no-send --port 1446`,
  );
  process.exit(3);
}

/** The pid this probe started, or null — so even a WM_CLOSE can be aimed at it alone. */
export function startedPidOrNull() {
  return startedPid;
}

/** Stop the pid this probe started, and nothing else. A no-op when it started nothing. */
export function stopStarted() {
  if (startedPid === null) return;
  const verdict = stopByPid(startedPid);
  console.log(`  teardown: ${verdict.reason}`);
  startedPid = null;
}
