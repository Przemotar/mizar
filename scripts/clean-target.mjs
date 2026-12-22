// B277: trims Rust's build caches that only grow. On 2026-10-21 `src-tauri/target` held 60 GB (29 GB
// of it `debug/incremental`) and the disk reached 100 % in the middle of a night run. This removes
// the incremental caches (rebuilt on the next compile; they speed up a rebuild, they do not hold
// anything else) and the `*.bak-*` copies `pnpm build:exe` leaves when it renames a locked exe aside
// - keeping the newest three renames. `--dry-run` only reports.
// B383 (2026-10-26, the disk nearly full): `debug` itself grew to 46 GB - every build's test binaries
// and crate builds stay in `debug/deps`, and nothing else ever removes them. Past `DEBUG_CAP_GB` the
// whole `debug` dir goes (the next `cargo test` rebuilds it in a few minutes); `release` (his running
// copy) is never touched. release-check and the session-end skill run this script.
// 2026-12-22: `installer` (a release's own build, 6.6 GB) and `audit` stayed for good. A profile other
// than `release` that nothing was built in for STALE_DAYS goes whole; the next build makes it again.
import { existsSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const TARGET = join(dirname(fileURLToPath(import.meta.url)), "..", "src-tauri", "target");
const DRY = process.argv.includes("--dry-run");

export const DEBUG_CAP_GB = 15;

/** B383: is `debug` (after its incremental cache went) big enough to remove whole? Pure. */
export function debugOverCap(bytes, capGb = DEBUG_CAP_GB) {
  return bytes > capGb * 1024 ** 3;
}

export const STALE_DAYS = 7;

/** The profiles nothing was built in for STALE_DAYS, never `release` (the running copy). `built`: profile -> the
 *  time of its newest build, null when it does not exist. Pure. */
export function staleProfiles(built, now) {
  return Object.keys(built).filter((p) => p !== "release" && built[p] !== null && now - built[p] > STALE_DAYS * 24 * 3600 * 1000);
}

/** When a profile was last built in: its newest entry, two levels deep (`installer/release/<exe>`). */
function lastBuilt(p) {
  if (!existsSync(p)) return null;
  const times = [];
  const look = (d, deep) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const q = join(d, e.name);
      try {
        times.push(statSync(q).mtimeMs);
      } catch {
        continue; // gone between the listing and the look
      }
      if (deep && e.isDirectory()) look(q, false);
    }
  };
  look(p, true);
  return Math.max(0, ...times);
}

function sizeOf(p) {
  let total = 0;
  const walk = (q) => {
    let st;
    try {
      st = statSync(q);
    } catch {
      return;
    }
    if (st.isDirectory()) for (const e of readdirSync(q)) walk(join(q, e));
    else total += st.size;
  };
  walk(p);
  return total;
}

const gb = (n) => `${(n / 1024 ** 3).toFixed(1)} GB`;
let freed = 0;
const remove = (p) => {
  const n = sizeOf(p);
  console.log(`${DRY ? "would remove" : "removing"} ${p} (${gb(n)})`);
  if (DRY) {
    freed += n;
    return;
  }
  try {
    rmSync(p, { recursive: true, force: true });
    freed += n;
  } catch (e) {
    // a copy a running app still holds (Windows) stays; the next run takes it
    console.log(`  kept (in use): ${e.code ?? e.message}`);
  }
};

function main() {
  for (const profile of ["debug", "release", "audit"]) {
    const inc = join(TARGET, profile, "incremental");
    if (existsSync(inc)) remove(inc);
  }
  const release = join(TARGET, "release");
  if (existsSync(release)) {
    // one rename-aside puts several files under one stamp (exe, dll, host); keep the newest three stamps
    const stampOf = (f) => /\.bak-(\d{8}-\d{4,6})/.exec(f)?.[1] ?? null;
    const files = [release, join(release, "x64")].filter(existsSync).flatMap((d) => readdirSync(d).filter(stampOf).map((f) => join(d, f)));
    const stamps = [...new Set(files.map((f) => stampOf(f)))].sort().reverse();
    const keep = new Set(stamps.slice(0, 3));
    for (const f of files) if (!keep.has(stampOf(f))) remove(f);
  }
  // what an earlier run moved aside and could not remove whole
  if (existsSync(TARGET)) for (const e of readdirSync(TARGET)) if (e.endsWith(".stale")) remove(join(TARGET, e));
  const built = Object.fromEntries(["debug", "audit", "installer"].map((p) => [p, lastBuilt(join(TARGET, p))]));
  for (const p of staleProfiles(built, Date.now())) {
    const dir = join(TARGET, p);
    if (DRY) {
      remove(dir);
      continue;
    }
    // Windows refuses to move a folder a program runs from: that one stays whole, never half removed
    const aside = `${dir}.stale`;
    try {
      renameSync(dir, aside);
    } catch (e) {
      console.log(`keeping ${dir} (in use: ${e.code ?? e.message})`);
      continue;
    }
    remove(aside);
  }
  const debug = join(TARGET, "debug");
  if (existsSync(debug)) {
    const n = sizeOf(debug);
    if (debugOverCap(n)) remove(debug);
    else console.log(`keeping ${debug} (${gb(n)}, under the ${DEBUG_CAP_GB} GB cap)`);
  }
  console.log(`clean-target: ${DRY ? "would free" : "freed"} ${gb(freed)}`);
}

// Run when executed, not when a test imports the rule. Review 2026-10-27: compared as real paths,
// case-blind on Windows (a drive letter's case or a junction made the URL test silently skip).
const real = (p) => {
  try {
    const r = realpathSync(p);
    return process.platform === "win32" ? r.toLowerCase() : r;
  } catch {
    return p;
  }
};
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) main();
