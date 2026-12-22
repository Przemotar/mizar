// B222 (owner 2026-10-18: "do the builds and fixes not take too long? can it be sped up?" -> "yes,
// write 1, 3 and 4"): the release suite as one command. `pnpm release-check` runs verify, cargo test
// (all targets), the build and the full gate in that order - never two at once, they froze his
// machine before - stops at the first failure, prints each step's time and the totals, and leaves
// one log per step (the path is printed). `--from <step>` resumes after a fixed failure.
// B233: after the gate, `perf` (`pnpm perf-check`: nine panes measured against this machine's
// baseline, a budget per figure); on by default, `--no-perf` skips it.
// Owner 2026-10-21 ("can we cut more from the checks?" -> "all three"): a release of 0.1.x runs the
// QUICK suite - the JS checks; the Rust checks (fmt, clippy, cargo test) only when `src-tauri/`
// changed since the last tag; the gate for the areas the change reaches plus a fixed smoke set, in
// the dark theme (a Mac light state runs dark: the platform stays covered). `--full` runs it all
// (both themes, every state, the Rust checks), and so does the first run after a week without a
// full one (the stamp: `.release-check-full`, untracked) - before every minor release run `--full`.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, statfsSync, writeFileSync } from "node:fs";
import { freemem, tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const STEPS = [
  { id: "verify", cmd: "pnpm", args: ["verify"], cwd: ROOT },
  { id: "knip", cmd: "pnpm", args: ["knip", "&&", "node", "scripts/export-check.mjs", "&&", "node", "scripts/ratchet.mjs"], cwd: ROOT }, // B444: + every tracked path whitelisted or deferred; B643: + the ratchet
  { id: "cargo", cmd: "cargo", args: ["test", "--all-targets"], cwd: join(ROOT, "src-tauri") },
  { id: "build", cmd: "pnpm", args: ["build"], cwd: ROOT },
  { id: "gate", cmd: "pnpm", args: ["gate", "--jobs", "3"], cwd: ROOT },
  // B626 send set (his pick 2026-11-26, D0024): every message once on real Claude Code
  { id: "sends", cmd: "pnpm", args: ["send-check"], cwd: ROOT },
  { id: "perf", cmd: "pnpm", args: ["perf-check"], cwd: ROOT },
];

export const FULL_EVERY_DAYS = 7;
export const FULL_STAMP = join(ROOT, ".release-check-full");
/** B277: the last green run - which commit, which mode, from which step - read by `pnpm release:cut`,
 *  which refuses to cut a release of a commit no green suite checked. Untracked. */
export const GREEN_STAMP = join(ROOT, ".release-check-green");
/** B490: the whole vitest suite green on a commit (written by `pnpm test`, scripts/vitest-stamped.mjs). */
export const VITEST_STAMP = join(ROOT, ".vitest-green");

/** The quick suite's steps: `verify` without the Rust checks, which go to `cargo` (dropped when the
 *  Rust side did not change), and the gate for the changed areas + the smoke set, dark only. */
export function quickSteps({ rustChanged, ref, vitestGreen = false }) {
  // B490 (owner 2026-11-08, pick 7): a whole `pnpm test` already green on this clean commit is not run
  // again; the other JS checks still run.
  const vitest = vitestGreen ? [] : ["&&", "pnpm", "exec", "vitest", "--run"];
  const steps = [
    { id: "verify", cmd: "pnpm", args: ["lint", "&&", "pnpm", "exec", "tsc", "-b", "&&", "pnpm", "test:types", ...vitest, "&&", "pnpm", "identity:check", "&&", "pnpm", "privacy:check", "&&", "pnpm", "version:check"], cwd: ROOT, vitestGreen },
    { id: "knip", cmd: "pnpm", args: ["knip", "&&", "node", "scripts/export-check.mjs", "&&", "node", "scripts/ratchet.mjs"], cwd: ROOT }, // B444: + every tracked path whitelisted or deferred; B643: + the ratchet
    ...(rustChanged ? [{ id: "cargo", cmd: "pnpm", args: ["fmt:check", "&&", "pnpm", "clippy", "&&", "cd", "src-tauri", "&&", "cargo", "test", "--all-targets"], cwd: ROOT }] : []),
    { id: "build", cmd: "pnpm", args: ["build"], cwd: ROOT },
    { id: "gate", cmd: "pnpm", args: ["gate", "--jobs", "3", "--changed", ref, "--smoke", "--dark-only"], cwd: ROOT },
    { id: "sends", cmd: "pnpm", args: ["send-check"], cwd: ROOT },
    { id: "perf", cmd: "pnpm", args: ["perf-check"], cwd: ROOT },
  ];
  return steps;
}

/** B490: `pnpm test` (scripts/vitest-stamped.mjs) left a green stamp for exactly this clean commit. */
export function vitestGreenOn(stampText, head, dirty) {
  if (dirty || !stampText) return false;
  try {
    return JSON.parse(stampText).head === head;
  } catch {
    return false;
  }
}

/** Full or quick: `--full`, `--quick`, else full when the last full run is older than a week. */
export function wantFull(argv, lastFullMs, now = Date.now()) {
  if (argv.includes("--full")) return true;
  if (argv.includes("--quick")) return false;
  return !lastFullMs || now - lastFullMs > FULL_EVERY_DAYS * 86_400_000;
}

/** The steps of one run: `--from <step>` starts there, `--only <step>` runs that one (CI's gate, which gets
 *  the re-run of a failed state on its own; it leaves no stamp), `--no-perf` leaves the perf step out. */
export function plan(argv, ctx = { full: true, rustChanged: true, ref: "HEAD" }) {
  const all = ctx.full ? STEPS : quickSteps(ctx);
  if (argv.includes("--only")) return all.filter((s) => s.id === argv[argv.indexOf("--only") + 1]);
  const from = argv.includes("--from") ? argv[argv.indexOf("--from") + 1] : null;
  const steps = from ? all.slice(Math.max(0, all.findIndex((s) => s.id === from))) : all;
  return argv.includes("--no-perf") ? steps.filter((s) => s.id !== "perf") : steps;
}

const git = (args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();

/** The last release tag, and whether the Rust side changed since it (tracked or untracked files). */
function since() {
  let ref = "HEAD";
  try {
    ref = git(["describe", "--tags", "--abbrev=0"]);
  } catch {
    return { ref, rustChanged: true };
  }
  const changed = git(["diff", "--name-only", ref, "--", "src-tauri"]) + git(["ls-files", "--others", "--exclude-standard", "--", "src-tauri"]);
  return { ref, rustChanged: changed.length > 0 };
}

function lastFull() {
  try {
    return existsSync(FULL_STAMP) ? Number(JSON.parse(readFileSync(FULL_STAMP, "utf8")).at) || 0 : 0;
  } catch {
    return 0;
  }
}

/** What a step's log says it covered, and whether a passing exit hides a failure. */
export function summarize(id, log) {
  const strip = log.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "");
  if (id === "verify") {
    const m = [...strip.matchAll(/Tests\s+(\d+) passed(?: \| (\d+) skipped)?/g)].pop();
    return { note: m ? `${m[1]} tests` : "tests: count not found", bad: /\d+ failed/.test(strip) ? "a test failed" : null };
  }
  if (id === "knip") {
    // B269 (1): knip prints one "<Kind> (N)" header per class of finding, nothing when clean
    const n = [...strip.matchAll(/^[A-Z][\w ]+ \((\d+)\)\s*$/gm)].reduce((a, m) => a + Number(m[1]), 0);
    return { note: n ? `${n} dead-code finding(s)` : "no dead code", bad: n ? `${n} knip finding(s)` : null };
  }
  if (id === "cargo") {
    const n = [...strip.matchAll(/test result: ok\. (\d+) passed/g)].reduce((a, m) => a + Number(m[1]), 0);
    return { note: `${n} Rust tests`, bad: /test result: FAILED/.test(strip) ? "a Rust test failed" : null };
  }
  if (id === "build") {
    // a `tsc -b` error inside the build can end behind exit 0 (CLAUDE.md, Tauri build traps)
    const bad = /error TS\d+|ELIFECYCLE/.test(strip) ? "TypeScript error or ELIFECYCLE in the log" : !/built in/.test(strip) ? "no \"built in\" line" : null;
    return { note: "dist built", bad };
  }
  if (id === "gate") {
    const ok = (strip.match(/^✓ \S/gm) ?? []).length - (/✓ render-audit:/.test(strip) ? 1 : 0);
    const failed = (strip.match(/^✗ (?!RENDER-AUDIT|DARK|--only)\S/gm) ?? []).length;
    return { note: `${ok + failed} states`, bad: failed || /RENDER-AUDIT FAILED/.test(strip) ? `${failed} state(s) failed` : null };
  }
  if (id === "sends") {
    // B626 send set (D0024): qa-run --count-sends prints one verdict line
    const all = strip.match(/send-check: all (\d+) message\(s\) exactly once/);
    const bad = strip.match(/send-check: (\d+) of (\d+) message\(s\) not exactly once/);
    if (bad) return { note: `${bad[1]} of ${bad[2]} messages not once`, bad: `${bad[1]} message(s) not exactly once` };
    return all ? { note: `${all[1]} messages once each`, bad: null } : { note: "no verdict line", bad: "send-check printed no verdict" };
  }
  if (id === "perf") {
    const line = [...strip.matchAll(/^perf-check: (pass|FAILED)\b.*$/gm)].pop();
    if (!line) return { note: "no verdict line", bad: "perf-check printed no verdict" };
    const over = line[0].match(/(\d+) figure\(s\) over budget/);
    if (line[1] === "FAILED") return { note: over ? `${over[1]} figure(s) over budget` : "failed", bad: over ? `${over[1]} figure(s) over budget` : "perf-check failed" };
    const within = line[0].match(/(\d+) figure\(s\) within budget/);
    const note = within ? `${within[1]} figures within budget` : /baseline (recorded|updated)/.test(line[0]) ? "baseline recorded - commit scripts/perf/baseline.json" : "pass";
    return { note, bad: null };
  }
  return { note: "", bad: null };
}

// B277 (the nights of 2026-10-19 and 2026-10-21: suites killed for low memory, a disk at 100 %):
// before it starts, the suite checks the room it needs and waits (up to 10 minutes) rather than
// start into a machine that cannot hold it.
export const MIN_FREE_MEM_GB = 3;
export const MIN_FREE_DISK_GB = 25;
const HEAVY = ["cargo", "rustc", "chrome-headless-shell"];

/** What stops the suite from starting now; [] = go. Pure. */
export function preflightProblems({ freeMemGb, freeDiskGb, heavy }) {
  const p = [];
  if (freeMemGb < MIN_FREE_MEM_GB) p.push(`only ${freeMemGb.toFixed(1)} GB of memory free (needs ${MIN_FREE_MEM_GB})`);
  if (freeDiskGb < MIN_FREE_DISK_GB) p.push(`only ${freeDiskGb.toFixed(0)} GB of disk free (needs ${MIN_FREE_DISK_GB}; try pnpm clean:target)`);
  if (heavy.length) p.push(`another heavy process is running: ${heavy.join(", ")}`);
  return p;
}

/**
 * B308: memory macOS can hand out now, from `vm_stat`: free + inactive + speculative + purgeable
 * pages. `os.freemem()` there counts the free pages alone (0.6 GB on an idle 32 GB Mac with 11 GB
 * inactive), so the suite refused to start on a machine with room. Pure; null when unparsable.
 */
export function vmStatAvailableBytes(text) {
  const size = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  if (!size) return null;
  const pages = (label) => Number(new RegExp(`^Pages ${label}:\\s+(\\d+)`, "m").exec(text)?.[1] ?? 0);
  return (pages("free") + pages("inactive") + pages("speculative") + pages("purgeable")) * size;
}

function freeMemBytes() {
  if (process.platform === "darwin") {
    try {
      const avail = vmStatAvailableBytes(execFileSync("vm_stat", { encoding: "utf8" }));
      if (avail) return avail;
    } catch {
      // vm_stat unavailable: fall back to what node reports
    }
  }
  return freemem();
}

/** Is process `name` in a `tasklist /FO CSV` or `ps -o comm=` listing? Pure. */
export function heavyIn(list, name) {
  return new RegExp(String.raw`(^|[\\/"])${name}(\.exe)?(["\s]|$)`, "im").test(list);
}

function heavyRunning() {
  try {
    const list =
      process.platform === "win32"
        ? execFileSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" })
        : execFileSync("ps", ["-A", "-o", "comm="], { encoding: "utf8" });
    return HEAVY.filter((h) => heavyIn(list, h));
  } catch {
    return [];
  }
}

async function preflight() {
  for (let i = 0; i < 20; i++) {
    let freeDiskGb = Infinity;
    try {
      const s = statfsSync(ROOT);
      freeDiskGb = (s.bavail * s.bsize) / 1024 ** 3;
    } catch {
      // statfs unavailable: the disk is not checked
    }
    const problems = preflightProblems({ freeMemGb: freeMemBytes() / 1024 ** 3, freeDiskGb, heavy: heavyRunning() });
    if (!problems.length) return;
    if (i === 0) console.log(`release-check: waiting for room - ${problems.join("; ")}`);
    if (i === 19) {
      console.log(`release-check: not started - ${problems.join("; ")}`);
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 30_000));
  }
}

/** B277: the failed state names in a gate log (a `~dark` suffix of the quick suite dropped). */
export function failedStates(text) {
  return [...text.matchAll(/^✗ (?!RENDER-AUDIT|DARK|--only)(\S+)/gm)].map((m) => m[1].replace(/~dark$/, ""));
}

export const fmtTime = (ms) => {
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s` : `${s} s`;
};

function run(step, logPath) {
  return new Promise((done) => {
    const out = createWriteStream(logPath);
    let text = "";
    // one command line through the shell (pnpm / cargo are .cmd shims on Windows); the arguments are ours
    // 28.11: knip's parser reserves 6 GiB of virtual memory per buffer (oxc raw transfer) and failed
    // with "Array buffer allocation failed" on a machine with 5.5 GB of commit left; the plain parse
    // gives the same findings (one run: clean either way, 47 s)
    const env = step.id === "knip" ? { ...process.env, KNIP_DISABLE_RAW_TRANSFER: "1" } : process.env;
    const child = spawn([step.cmd, ...step.args].join(" "), { cwd: step.cwd, shell: true, env });
    const take = (d) => { const s = d.toString(); text += s; out.write(s); };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("close", (code) => { out.end(); done({ code: code ?? 1, text }); });
  });
}

async function main() {
  if (!process.argv.includes("--no-preflight")) {
    await preflight();
    // B383: trim the build caches that only grow (target/debug past its cap went to 46 GB) - only
    // after the preflight saw no other cargo running (review 2026-10-27: not under --no-preflight)
    spawnSync(process.execPath, [join(ROOT, "scripts", "clean-target.mjs")], { cwd: ROOT, stdio: "inherit" });
  }
  // the commit the suite checks is the one at its START (a commit made while it runs is not checked)
  const headAtStart = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  const dirtyAtStart = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: ROOT, encoding: "utf8" }).trim() !== "";
  const { ref, rustChanged } = since();
  const last = lastFull();
  const full = wantFull(process.argv, last);
  const vitestGreen = !full && vitestGreenOn(existsSync(VITEST_STAMP) ? readFileSync(VITEST_STAMP, "utf8") : "", headAtStart, dirtyAtStart);
  const steps = plan(process.argv, { full, rustChanged, ref, vitestGreen });
  const dir = join(tmpdir(), "claude-launcher-release-check", new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const why = full
    ? process.argv.includes("--full") ? "--full" : last ? `the last full run is over ${FULL_EVERY_DAYS} days old` : "no full run recorded yet"
    : `the gate for the areas changed since ${ref} + the smoke set, dark only${rustChanged ? "" : `; no Rust change since ${ref}, so no Rust checks`}`;
  console.log(`release-check: ${full ? "FULL" : "QUICK"} (${why})`);
  console.log(`release-check: ${steps.map((s) => s.id).join(" -> ")}, one at a time; logs in ${dir}`);
  const total = Date.now();
  const rows = [];
  const flaky = [];
  for (const step of steps) {
    const t = Date.now();
    process.stdout.write(`  ${step.id} ... `);
    const log = join(dir, `${step.id}.log`);
    const { code, text } = await run(step, log);
    let { note, bad } = summarize(step.id, text);
    // B490: vitest was left out - green on this commit already (pnpm test)
    if (step.id === "verify" && step.vitestGreen && !/\d+ failed/.test(text)) {
      note = "vitest green on this commit already (pnpm test); lint, tsc, types, identity, version";
      bad = null;
    }
    let failed = code !== 0 || bad;
    // B277: a gate state that failed under the parallel load is run once more on its own; when every
    // failed state passes alone the gate counts as green, and the states are named as flaky
    if (failed && step.id === "gate") {
      const names = failedStates(text);
      if (names.length && names.length <= 12) {
        const again = await run({ ...step, args: ["gate", "--jobs", "1", "--only", names.join(",")] }, join(dir, "gate-rerun.log"));
        if (again.code === 0 && failedStates(again.text).length === 0) {
          flaky.push(...names);
          note = `${note}; ${names.length} flaky under load, green alone: ${names.join(", ")}`;
          bad = null;
          failed = false;
        } else {
          note = `${note}; re-run alone - still failing: ${failedStates(again.text).join(", ") || "see gate-rerun.log"}`;
        }
      }
    }
    const ms = Date.now() - t;
    rows.push({ id: step.id, ms, note, failed });
    console.log(`${failed ? "FAILED" : "ok"} in ${fmtTime(ms)} (${note})${failed ? ` - ${bad ?? `exit ${code}`}; log: ${log}` : ""}`);
    if (failed) {
      if (step.id === "gate") console.log(text.split("\n").filter((l) => /^✗ /.test(l)).join("\n"));
      console.log(`release-check: stopped at ${step.id} after ${fmtTime(Date.now() - total)}; fix it and resume with \`pnpm release-check --from ${step.id}\`.`);
      process.exit(1);
    }
  }
  console.log(`release-check: green in ${fmtTime(Date.now() - total)} - ${rows.map((r) => `${r.id} ${fmtTime(r.ms)}`).join(", ")}.`);
  if (process.argv.includes("--only")) return;
  // a full run from the start resets the weekly clock
  if (full && !process.argv.includes("--from")) writeFileSync(FULL_STAMP, JSON.stringify({ at: Date.now(), ref }) + "\n");
  const head = headAtStart;
  const dirty = dirtyAtStart;
  const fromIdx = process.argv.indexOf("--from");
  writeFileSync(GREEN_STAMP, JSON.stringify({ at: Date.now(), head, dirty, full, from: fromIdx > -1 ? process.argv[fromIdx + 1] : null, flaky }) + "\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
