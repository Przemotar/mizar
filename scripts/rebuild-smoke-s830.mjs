// T1742 (s830) — live smoke for the self-rebuild.
//
// What it proves: the exact command sequence `rebuild::rebuild_blocking` runs really does produce
// the artifact `artifact_path()` expects, in the real checkout, on this machine. That is the half
// no unit test can reach — `cargo test` pins the install PLAN (on a temp copy) and vitest pins the
// UI states (mocked IPC), but neither can tell you that `tauri build --bundles app` still works
// here or that the bundle lands where the Rust side goes looking for it.
//
// What it does NOT prove, deliberately: the swap and the restart. Installing over the running
// launcher from a smoke script is exactly the destructive move the pure-plan split exists to keep
// out of tests (`cargo test rebuild::tests::the_runner_executes_a_real_plan_on_a_temp_copy` runs
// the same plan against throwaway directories instead).
//
// Usage: node scripts/rebuild-smoke-s830.mjs   (from the launcher folder; ~5 min)

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, createWriteStream, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LOG_DIR = join(SOURCE_DIR, "verification-reports");
const LOG = join(LOG_DIR, "rebuild-smoke-s830.log");

const productName = JSON.parse(readFileSync(join(SOURCE_DIR, "src-tauri", "tauri.conf.json"), "utf8")).productName;
// The same path `rebuild::artifact_path(.., Os::Mac)` builds.
const ARTIFACT = join(SOURCE_DIR, "src-tauri", "target", "release", "bundle", "macos", `${productName}.app`);

mkdirSync(LOG_DIR, { recursive: true });
const log = createWriteStream(LOG, { flags: "w" });

function run(cmd, args) {
  return new Promise((res, rej) => {
    const pretty = `${cmd} ${args.join(" ")}`;
    log.write(`\n$ ${pretty}\n`);
    process.stdout.write(`$ ${pretty}\n`);
    const child = spawn(cmd, args, { cwd: SOURCE_DIR, stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (b) => log.write(b));
    }
    child.on("error", rej);
    // Verdict from the exit status AND, below, from the artifact itself — a tauri build can report
    // success while a silently-aborted frontend step leaves a stale bundle (rebuild hub § 1).
    child.on("close", (code) => (code === 0 ? res() : rej(new Error(`${pretty} exited ${code}`))));
  });
}

const before = existsSync(ARTIFACT) ? statMtime(ARTIFACT) : 0;
function statMtime(p) {
  return Number(statSync(p).mtimeMs);
}

try {
  if (!existsSync(join(SOURCE_DIR, "node_modules"))) await run("pnpm", ["install", "--frozen-lockfile"]);
  await run("pnpm", ["build"]);
  await run("pnpm", ["tauri", "build", "--bundles", "app"]);

  if (!existsSync(ARTIFACT)) throw new Error(`build claimed success but ${ARTIFACT} is not there`);
  const after = statMtime(ARTIFACT);
  if (after <= before) throw new Error(`${ARTIFACT} mtime did not advance — a stale bundle passed as fresh`);
  const binary = join(ARTIFACT, "Contents", "MacOS", "claude-launcher");
  if (!existsSync(binary)) throw new Error(`${binary} missing — the bundle is not launchable`);

  log.write(`\nOK artifact=${ARTIFACT} mtime=${new Date(after).toISOString()}\n`);
  console.log(`OK — ${ARTIFACT}\nfull transcript: ${LOG}`);
} catch (err) {
  log.write(`\nFAIL ${err.message}\n`);
  console.error(`FAIL — ${err.message}\nfull transcript: ${LOG}`);
  process.exitCode = 1;
}
