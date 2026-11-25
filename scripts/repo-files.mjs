// B643 part 3 (g): the one file list and the one "is this a test" rule of the repo's checks
// (ratchet.mjs, owners.mjs, privacy-check.mjs). Each had its own walker and its own skip rule, so a
// test file one check skipped another counted.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** A test, not shipped code: a `__tests__/` or `test(s)/` folder, a `*.test.*` file, Rust's
 *  `tests.rs` / `*_tests.rs`. */
export const TEST_PATH = /(^|\/)(__tests__|tests?)\/|\.test\.[cm]?[jt]sx?$|(^|\/|_)tests\.rs$/;

export const isTestPath = (rel) => TEST_PATH.test(rel);

/** Every file on disk git knows or would add under `root` (`.gitignore` honoured), forward slashes;
 *  `null` when git cannot answer (the caller says how that fails). */
export function repoFiles(root) {
  const r = spawnSync("git", ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
  if (r.status !== 0) return null;
  return r.stdout.split("\n").filter((f) => f && existsSync(join(root, f)));
}
