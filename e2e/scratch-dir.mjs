// T1856 row 11 (s850): the e2e recipes create a throwaway project under `~/.claude-launcher/`
// per run (`accept-project-<pid>`, `survival-<mode>-<pid>`) and never removed it: 34 of them had
// piled up on one machine. A recipe now removes the directory IT created, and nothing else.
//
// s850 (accept run after T1865): on Windows the rm threw `EPERM` AFTER every step had passed - a
// just-stopped process still held the directory - and the throw crashed the run. Cleanup is
// housekeeping, never a verdict: it retries a transient lock with a short backoff, then gives up
// with the leftover path for a warning, and it never throws.

import { rmSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** Error codes a lock that is about to go away produces (Windows mostly). Anything else is final. */
const TRANSIENT = new Set(["EPERM", "EBUSY", "ENOTEMPTY", "EACCES"]);

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * The directory this run may remove: the recipe's own default scratch dir, never a `--dir` the
 * user passed (that is his folder), and never with `--keep` (he asked to look at it).
 */
export function scratchDirToRemove({ dir, defaultDir, keep }) {
  if (keep) return null;
  return resolve(dir) === resolve(defaultDir) ? resolve(dir) : null;
}

/**
 * Remove `path` only when it is a direct child of `root`.
 *
 * Returns `{ removed: true }`, `{ removed: false, leftover: null }` (not ours to remove), or
 * `{ removed: false, leftover: <path>, error: "<code>: <message>" }` when it stayed on disk after
 * the retries. Never throws. `attempts` tries in total, waiting `baseDelayMs`, then twice that, ...
 * between them. `rm` / `sleep` are injectable for the test.
 */
export function removeScratchDir(path, root, { attempts = 5, baseDelayMs = 100, rm = rmSync, sleep = sleepSync } = {}) {
  if (!path) return { removed: false, leftover: null };
  const p = resolve(path);
  if (dirname(p) !== resolve(root)) return { removed: false, leftover: null };
  let last = null;
  for (let i = 0; i < attempts; i++) {
    try {
      rm(p, { recursive: true, force: true });
      return { removed: true, leftover: null };
    } catch (err) {
      last = err;
      if (!TRANSIENT.has(err?.code) || i === attempts - 1) break;
      sleep(baseDelayMs * 2 ** i);
    }
  }
  return { removed: false, leftover: p, error: `${last?.code ?? "error"}: ${last?.message ?? String(last)}` };
}

/** The one line a recipe prints for the cleanup. A leftover is a WARNING - the exit code stays. */
export function scratchCleanupLine(result) {
  if (result.removed) return null;
  if (!result.leftover) return null;
  return `! warning: could not remove the throwaway project ${result.leftover} (${result.error}); delete it by hand. The run's result is unaffected.`;
}
