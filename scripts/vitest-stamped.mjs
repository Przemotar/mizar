// B490 (owner 2026-11-08, pick 7): `pnpm test` runs the whole vitest suite and, when it is green on a
// clean tree, stamps the commit (`.vitest-green`, untracked). The quick release suite then does not run
// the same suite on the same commit again (scripts/release-check.mjs, `vitestGreenOn`).
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const VITEST_STAMP = join(ROOT, ".vitest-green");

const git = (args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const head = git(["rev-parse", "HEAD"]);
  const clean = git(["status", "--porcelain"]) === "";
  const r = spawnSync("pnpm", ["exec", "vitest", "--run", ...process.argv.slice(2)], { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" });
  const code = r.status ?? 1;
  // a filtered run (extra arguments) or a dirty tree proves nothing about the commit
  if (code === 0 && clean && process.argv.length <= 2 && git(["rev-parse", "HEAD"]) === head) {
    writeFileSync(VITEST_STAMP, JSON.stringify({ head, at: Date.now() }) + "\n");
  }
  process.exit(code);
}
