// B818 (found 3.12 in B817's work): the gate rendered whatever dist/ held. After a source change
// without `pnpm build`, `gate --changed` judged the previous build and said green - B817's spinner
// change was "checked" on a dist built before it. The gate now builds when a source is newer.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** What dist/ is built from: the source tree, the page, the bundler's config and the dependency patches. */
export const DIST_INPUTS = ["src", "index.html", "vite.config.ts", "package.json", "patches"];

/** The newest mtime (ms) among `paths` under `root` (directories walked; a missing path skipped). */
export function newestMtime(root, paths = DIST_INPUTS, stat = statSync, list = (d) => readdirSync(d, { withFileTypes: true })) {
  let newest = 0;
  const walk = (p) => {
    let s;
    try { s = stat(p); } catch { return; }
    if (s.isDirectory()) {
      for (const e of list(p)) if (!e.name.startsWith(".") && e.name !== "node_modules" && e.name !== "__tests__") walk(join(p, e.name));
    } else if (s.mtimeMs > newest) newest = s.mtimeMs;
  };
  for (const p of paths) walk(join(root, p));
  return newest;
}

/** dist/ is stale when a source is newer than its index.html (a missing index is stale). */
export function distIsStale(root, indexPath, stat = statSync, list) {
  let built;
  try { built = stat(indexPath).mtimeMs; } catch { return true; }
  return newestMtime(root, DIST_INPUTS, stat, list) > built;
}
