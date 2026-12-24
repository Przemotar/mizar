// Does the app on a release's .dmg start? Mounted, copied out as a person would, its signature read,
// then started once per processor in an empty home folder: it answers on its own port and goes on
// running. Its window stays outside the screen; on CI (or with --show) it is shown, and has to come up
// from the page, not from the fallback. Nothing of the machine's own Mizar is read or written, but two
// copies of one version cannot run at once, so it refuses while a Mizar is open.
//
//   node scripts/mac-installer-check.mjs <Mizar_x.y.z_universal.dmg> [--keep] [--show]

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const PORT = 1497;
const START_MS = 45_000;
const SHOWN = Boolean(process.env.CI) || process.argv.includes("--show");
const dmg = process.argv[2];
const run = (cmd, ...args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout + r.stderr;
};

if (process.platform !== "darwin" || !dmg || !existsSync(dmg)) throw new Error("usage, on a Mac: node scripts/mac-installer-check.mjs <file.dmg>");
if (spawnSync("pgrep", ["-f", "Mizar.app/Contents/MacOS/claude-launcher"]).status === 0) throw new Error("a Mizar is open here: quit it first");

const dir = mkdtempSync(join(tmpdir(), "mizar-installer-"));
const volume = join(dir, "volume");
const app = join(dir, "Mizar.app");
let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
  if (!ok) failed++;
};
/** The app's log in a home folder, whatever its name. */
const logOf = (home) => {
  const logs = join(home, "Library", "Logs", "com.ptarkowski.mizar");
  return existsSync(logs) ? readdirSync(logs).filter((f) => f.endsWith(".log")).map((f) => readFileSync(join(logs, f), "utf8")).join("\n") : "";
};

/** One start in an empty home folder; answers whether its window came from the page in time. */
async function starts(arch, go = 1) {
  const home = join(dir, `home-${arch}-${go}`);
  mkdirSync(home);
  const child = spawn("arch", [`-${arch}`, join(app, "Contents", "MacOS", "claude-launcher")], {
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, CFFIXED_USER_HOME: home, TMPDIR: process.env.TMPDIR ?? "/tmp", LC_HOOK_PORT: String(PORT), CLAUDE_LAUNCHER_BACKGROUND_WINDOW: SHOWN ? "" : "1" },
    stdio: "ignore",
  });
  let gone = null;
  child.on("exit", (code, signal) => (gone = signal ?? code));
  let answered = false;
  const from = Date.now();
  while (!answered && gone === null && Date.now() - from < START_MS) {
    await sleep(250);
    answered = await fetch(`http://127.0.0.1:${PORT}/orchestrator/health`).then((r) => r.ok, () => false);
  }
  check(`${arch}: the app starts`, answered && gone === null, gone === null ? `${Date.now() - from} ms` : `it ended with ${gone}`);
  await sleep(6000); // past the window's own fallback (3 s)
  const log = logOf(home);
  check(`${arch}: it still runs`, gone === null && log !== "");
  if (process.argv.includes("--keep")) console.log(`  log: ${home}`);
  child.kill("SIGTERM");
  for (let i = 0; i < 40 && gone === null; i++) await sleep(250);
  if (gone === null) child.kill("SIGKILL");
  return !/did not report its first frame/.test(log);
}

/** The window waits 3 s for the page, then shows anyway. A page that never reports misses it at every start;
 *  a slow machine (GitHub's) at its first ones. Judged on the machine's own processor: the other is emulated. */
async function windowFromPage(arch, first) {
  let came = first;
  let go = 1;
  while (!came && go < 4) came = await starts(arch, ++go);
  check(`${arch}: its window came from the page`, came, `start ${go}`);
}

try {
  mkdirSync(volume);
  run("hdiutil", "attach", "-nobrowse", "-readonly", "-mountpoint", volume, dmg);
  try {
    check("the Applications folder is beside the app", existsSync(join(volume, "Applications")));
    run("ditto", join(volume, "Mizar.app"), app);
  } finally {
    run("hdiutil", "detach", "-force", volume);
  }
  run("codesign", "--verify", "--deep", "--strict", app);
  check("signed with the release certificate", /Authority=Mizar Release/.test(run("codesign", "-dvv", app)));
  const resources = readdirSync(join(app, "Contents", "Resources"));
  check("no Windows files inside", !resources.some((f) => /\.(dll|exe)$|^x64$/i.test(f)), resources.join(", "));
  const own = process.arch === "x64" ? "x86_64" : "arm64";
  for (const arch of ["arm64", "x86_64"]) {
    const came = await starts(arch);
    if (SHOWN && arch === own) await windowFromPage(arch, came);
  }
} finally {
  if (!process.argv.includes("--keep")) rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `mac-installer-check: ${failed} failed` : "mac-installer-check: all right");
process.exit(failed ? 1 : 0);
