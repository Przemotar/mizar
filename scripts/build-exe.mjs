// B277: `pnpm build:exe` - the release build of this checkout, done the way the maintainer's rules
// say, in one command instead of a hand-written sequence every time:
//   1. on Windows, rename aside the files a running copy locks (the exe, conpty.dll,
//      x64/OpenConsole.exe, claude-session-host.exe) to `<name>.bak-<stamp>.<ext>` - a running exe
//      can be renamed, not overwritten (os error 32); an `os error 5` is retried once after a pause;
//   2. `pnpm tauri:build --no-bundle`, its log kept in the temp folder;
//   3. the three checks a build must pass to count: the exe's mtime advanced, a clean log (`built in`,
//      no `error TS` / `ELIFECYCLE`, which `tsc -b` inside `pnpm build` can hide behind exit 0), and
//      the frontend inside the exe (`index.html` appears in it).
// Prints "exe ready" only when all three hold. `--dry-run` shows what it would rename.
// B362: on the Mac his copy runs from the bundle (`bundle/macos/Mizar.app`), which
// `--no-bundle` never refreshed: there it builds `--bundles app` (as the in-app rebuild does,
// src-tauri/src/rebuild/build.rs), signs with the local identity when the keychain lists it as
// valid (APPLE_SIGNING_IDENTITY, unless one is set), checks the bundle's own binary, and runs
// `codesign --verify --deep --strict` on a signed bundle. stdin is closed (the CLI's prompts).
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, createWriteStream, existsSync, readFileSync, renameSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RELEASE = join(ROOT, "src-tauri", "target", "release");
const WIN = process.platform === "win32";
const MAC = process.platform === "darwin";
/** B362: the local signing identity (the in-app rebuild's LOCAL_SIGNING_IDENTITY). */
export const LOCAL_SIGNING_IDENTITY = "Coorbit Local";
export const MAC_APP = join(RELEASE, "bundle", "macos", "Mizar.app");

/** B362: the build's command line and where its binary lands, per platform. Pure. */
export function buildPlan(platform, { identityListed = false, identityInEnv = false } = {}) {
  if (platform === "darwin") {
    const sign = identityInEnv || identityListed;
    return {
      args: ["tauri:build", "--bundles", "app", "--features", "flight-recorder"],
      env: { MIZAR_FLIGHT_RECORDER: "1", ...(identityListed && !identityInEnv ? { APPLE_SIGNING_IDENTITY: LOCAL_SIGNING_IDENTITY } : {}) },
      exe: join(MAC_APP, "Contents", "MacOS", "claude-launcher"),
      verifySignature: sign,
    };
  }
  return {
    // B642: his copy carries the flight recorder (Cargo feature + the web view's define).
    args: ["tauri:build", "--no-bundle", "--features", "flight-recorder"],
    env: { MIZAR_FLIGHT_RECORDER: "1" },
    exe: join(RELEASE, platform === "win32" ? "claude-launcher.exe" : "claude-launcher"),
    verifySignature: false,
  };
}

/** B362: `security find-identity -v -p codesigning` lists the local identity as valid. Pure. */
export function listsLocalIdentity(findIdentity) {
  const quoted = `"${LOCAL_SIGNING_IDENTITY}"`;
  return findIdentity.split("\n").some((l) => l.includes(quoted) && !l.includes("CSSMERR_"));
}

const PLAN = buildPlan(process.platform, {
  identityInEnv: Boolean(process.env.APPLE_SIGNING_IDENTITY),
  identityListed: MAC
    ? listsLocalIdentity(spawnSync("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" }).stdout ?? "")
    : false,
});
const EXE = PLAN.exe;
const LOCKED = WIN ? ["claude-launcher.exe", "conpty.dll", "claude-session-host.exe", join("x64", "OpenConsole.exe")] : [];
const DRY = process.argv.includes("--dry-run");

const stamp = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
})();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** `claude-launcher.exe` -> `claude-launcher.bak-<stamp>.exe` (the name pnpm clean:target keeps three of). */
export function asideName(file, s) {
  const dot = file.lastIndexOf(".");
  return dot > file.lastIndexOf("/") && dot > file.lastIndexOf("\\") ? `${file.slice(0, dot)}.bak-${s}${file.slice(dot)}` : `${file}.bak-${s}`;
}

async function renameAside() {
  for (const rel of LOCKED) {
    const from = join(RELEASE, rel);
    if (!existsSync(from)) continue;
    const to = join(RELEASE, asideName(rel, stamp));
    if (DRY) {
      console.log(`would rename ${rel} -> ${asideName(rel, stamp)}`);
      continue;
    }
    try {
      renameSync(from, to);
    } catch (e) {
      // the lock outlives an exiting process by a moment: retry once, never kill anything
      if (e.code !== "EPERM" && e.code !== "EACCES" && e.code !== "EBUSY") throw e;
      await sleep(3000);
      renameSync(from, to);
    }
    console.log(`renamed aside: ${rel}`);
  }
  // B506: the symbols of the exe just set aside stay with it, so a freeze dump it writes
  // (main-thread-hang-*.dmp) can still be read after the next build overwrites the .pdb
  const pdb = join(RELEASE, "claude_launcher.pdb");
  if (WIN && !DRY && existsSync(pdb) && existsSync(join(RELEASE, asideName("claude-launcher.exe", stamp)))) {
    copyFileSync(pdb, join(RELEASE, asideName("claude_launcher.pdb", stamp)));
    console.log("kept aside: claude_launcher.pdb");
  }
}

/** A build that failed leaves no app at its place, and a closed Mizar could not be opened again: every
 *  file set aside goes back where the build put no new one. Returns what went back. */
export function putBack(dir, files, s) {
  return files.filter((rel) => {
    const aside = join(dir, asideName(rel, s));
    if (existsSync(join(dir, rel)) || !existsSync(aside)) return false;
    renameSync(aside, join(dir, rel));
    return true;
  });
}

function build(logPath) {
  return new Promise((resolveP) => {
    const log = createWriteStream(logPath);
    const child = spawn(WIN ? "pnpm.cmd" : "pnpm", PLAN.args, {
      cwd: ROOT,
      shell: WIN,
      env: { ...process.env, ...PLAN.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.pipe(log);
    child.stderr.pipe(log);
    child.on("close", (code) => {
      log.end(() => resolveP(code ?? 1));
    });
  });
}

/** The three checks, pure over what they read, so a test can feed them. */
export function verdict({ beforeMtime, afterMtime, log, exeBytes }) {
  const problems = [];
  if (!(afterMtime > beforeMtime)) problems.push("the exe's mtime did not advance");
  if (!/built in/.test(log)) problems.push("the log has no `built in`");
  if (/error TS\d+|ELIFECYCLE/.test(log)) problems.push("the log carries `error TS` or `ELIFECYCLE`");
  if (exeBytes && !exeBytes.includes("index.html")) problems.push("the frontend is not inside the exe (no index.html)");
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const beforeMtime = existsSync(EXE) ? statSync(EXE).mtimeMs : 0;
  await renameAside();
  if (DRY) process.exit(0);
  const logPath = join(tmpdir(), `mizar-build-${stamp}.log`);
  console.log(`building (log: ${logPath}) ...`);
  const code = await build(logPath);
  const log = readFileSync(logPath, "utf8");
  const afterMtime = existsSync(EXE) ? statSync(EXE).mtimeMs : 0;
  const exeBytes = existsSync(EXE) ? readFileSync(EXE).toString("latin1") : "";
  const problems = verdict({ beforeMtime, afterMtime, log, exeBytes });
  if (code !== 0) problems.unshift(`the build exited ${code}`);
  if (!problems.length && PLAN.verifySignature) {
    const v = spawnSync("codesign", ["--verify", "--deep", "--strict", MAC_APP], { encoding: "utf8" });
    if (v.status !== 0) problems.push(`codesign --verify failed: ${(v.stderr || v.stdout || "").trim().slice(0, 300)}`);
  }
  if (problems.length) {
    const back = putBack(RELEASE, LOCKED, stamp);
    if (back.length) console.error(`put back: ${back.join(", ")}`);
    console.error(`build:exe FAILED - ${problems.join("; ")}. Log: ${logPath}`);
    process.exit(1);
  }
  console.log(`exe ready: ${MAC ? MAC_APP : EXE} (${new Date(afterMtime).toLocaleString()})${PLAN.verifySignature ? ", signed and verified" : ""}`);
}
