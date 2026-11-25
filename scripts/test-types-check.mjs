// B277: the tests are typechecked. `tsconfig.json` leaves them out of `tsc -b`, so on 2026-10-21
// three tests that still imported files B264 had deleted surfaced only in the full release suite, a
// whole run later, and 89 more type errors in tests (props a component no longer takes, fixtures
// missing a required field, assertions on a field that does not exist and so always passed) had
// piled up unseen. This runs `tsc` over src + tests (`tsconfig.tests.json`: the app's settings, the
// unused-name checks off, `.mjs` scripts typed by inference) and fails on ANY type error.
//
// Incremental: the build info lives in `node_modules/.cache`, so a run after a small change rechecks
// only what it reaches (~15 s warm, ~30 s cold on a laptop).
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TSC = join(ROOT, "node_modules", "typescript", "bin", "tsc");
const BUILD_INFO = join(ROOT, "node_modules", ".cache", "tsc-tests.tsbuildinfo");

const r = spawnSync(
  process.execPath,
  [TSC, "-p", "tsconfig.tests.json", "--noEmit", "--incremental", "--tsBuildInfoFile", BUILD_INFO, "--pretty", "false"],
  { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
const errors = out.split(/\r?\n/).filter((l) => /error TS\d+/.test(l));

if (r.status !== 0 || errors.length) {
  console.error(`test-types-check: ${errors.length || "unknown"} type error(s) in src / tests (tsc -p tsconfig.tests.json):`);
  // the whole output, not only the first lines: a TS2322 explains itself on the lines below it
  process.stderr.write(out.endsWith("\n") ? out : `${out}\n`);
  process.exit(1);
}
console.log("test-types-check: src and tests typecheck clean");
