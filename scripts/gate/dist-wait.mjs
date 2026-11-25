// B223 (owner 2026-10-18, "yes, write 1, 3 and 4"): the gate died with "dist/index.html missing"
// when it started while `vite build --watch` was rewriting dist (twice in one session). It waits
// instead: for the file to exist and to stay unchanged for a moment, up to a limit, and says so.
import { statSync } from "node:fs";

/** Resolves true once `path` exists and its size and mtime held still for `stableMs`; false when
 *  `timeoutMs` passed first. `stat`, `now` and `sleep` are injectable for the test. */
export async function waitForStableFile(path, {
  timeoutMs = 60_000,
  stableMs = 1_500,
  pollMs = 250,
  stat = (p) => { try { const s = statSync(p); return `${s.size}:${s.mtimeMs}`; } catch { return null; } },
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  onWait = () => {},
} = {}) {
  const start = now();
  let last = stat(path), since = now(), told = false;
  for (;;) {
    if (last !== null && now() - since >= stableMs) return true;
    if (now() - start >= timeoutMs) return false;
    if (!told && last === null) { told = true; onWait(); }
    await sleep(pollMs);
    const cur = stat(path);
    if (cur !== last) { last = cur; since = now(); }
  }
}
