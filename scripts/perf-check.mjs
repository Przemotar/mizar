// B233 (owner 2026-10-18: "every now and then, or at least when we put Mizar live, it will be worth
// doing more serious stress tests and tests in general, to catch regressions or weak performance"):
// a perf gate with budgets. `pnpm perf-check` builds dist/ as a release has it and runs the nine-panes states file
// (scripts/perf/nine-panes.mjs) through the gate against it, reads the figures
// it writes (`<out>/perf9.json`) and holds each one to this machine's entry in
// scripts/perf/baseline.json. A figure fails past BOTH +30 % over its baseline and +20 ms absolute
// (the floor keeps a 4 ms -> 6 ms wobble from failing); a failing figure is measured again once, and
// only a second miss fails. Numbers differ per machine, so the baseline is keyed by os + cpu model:
// no entry for this machine = one is recorded (the median of three runs) and the check passes, saying so.
//   pnpm perf-check                    measure and compare
//   pnpm perf-check --update-baseline  measure three times and rewrite this machine's entry (medians)
// Set GATE_PORT when another gate may be running (the gate's server port, default 14990).
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, platform, arch, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const BASELINE_FILE = join(ROOT, "scripts", "perf", "baseline.json");
export const STATES_FILE = "scripts/perf/nine-panes.mjs";
/** The states files measured, each with the figures file it writes next to its shot; their figures
 *  share one table. B395 added the window scenario (four busy panes; the window and pane resizes). */
export const SCENARIOS = [
  { states: STATES_FILE, json: "perf9.json" },
  { states: "scripts/perf/window.mjs", json: "perfw.json" },
  // B395 (the product target, owner 2026-11-01: "it must work even on weaker machines"): the same
  // window scenario with the CPU slowed 4x; its figures carry the suffix X4
  { states: "scripts/perf/window.mjs", json: "perfw.json", cpu: 4, suffix: "X4" },
];
export const BUDGET = { pct: 0.3, absMs: 20 };
/** B395 (T3 plan row 14): a figure's budget also clears its own noise - twice the spread (max - min)
 *  of the runs its baseline was recorded from. The window scenario's run-to-run noise is up to ~2x on
 *  the same build (maximize 238 and 538 ms an hour apart); with the band recorded it is a verdict. */
export const NOISE_FACTOR = 2;
/** Figures printed beside their baseline but never a verdict (none since the noise band, B395). */
export const REPORT_ONLY = new Set();

/** The figures the scenarios write, with a line saying what each one is. */
export const FIGURES = {
  idleTaskMsPerSec: "main thread, nine panes idle (ms/s)",
  workingTaskMsPerSec: "main thread, five panes working (ms/s)",
  idleFullMs: "Full window click -> 2nd frame, idle (ms)",
  idleBackMs: "back from Full window, idle (ms)",
  workingFullMs: "Full window click -> 2nd frame, 5 working (ms)",
  workingBackMs: "back from Full window, 5 working (ms)",
  winMaximizeMs: "window maximize -> settled frame, 4 working (ms)",
  winRestoreMs: "window restore -> settled frame, 4 working (ms)",
  winUnhideMs: "window restored after 8 s minimized -> settled frame (ms)",
  paneFullMs: "pane Full window -> settled frame, 4 working (ms)",
  paneBackMs: "pane Restore the grid -> settled frame, 4 working (ms)",
  // B443: budgeted (a ms/s level, not a one-off frame: steady enough for the usual budget)
  winHiddenTaskMsPerSec: "main thread while minimized, 4 working (ms/s)",
  paneToDockMs: "pane to the dock -> settled frame, 4 working (ms)",
  paneFromDockMs: "pane back from the dock -> settled frame, 4 working (ms)",
  // B639: a press into another pane (it becomes the active one)
  paneActivateMs: "press into another pane -> settled frame, 4 working (ms)",
  // B616: one pane fills the window, three working siblings parked
  soloTaskMsPerSec: "main thread, solo with 3 working parked (ms/s)",
};
// the x4 run's figures: the same, the CPU slowed 4x
for (const [k, v] of Object.entries({ ...FIGURES })) if (/^(win|pane|solo)/.test(k)) FIGURES[`${k}X4`] = `${v}, CPU x4`;

/** This machine's key in the baseline file: os + cpu model (no host name, no user). */
export function machineKey({ os = platform(), cpu = cpus()[0]?.model ?? "unknown cpu", a = arch() } = {}) {
  return `${os}-${a} ${cpu.replace(/\s+/g, " ").trim()}`;
}

/** The budget of one figure: over the baseline by the share, the absolute floor and its own noise. */
export const budgetOf = (base, { pct, absMs } = BUDGET, noise = 0) =>
  Math.round(Math.max(base * (1 + pct), base + absMs, base + NOISE_FACTOR * noise) * 10) / 10;

/**
 * Baseline figures + measured figures -> one row per figure:
 *   ok    within budget          over   past the budget (a failure)
 *   new   no baseline figure     missing  the run measured nothing for a baseline figure (a failure)
 *   report  a report-only figure (REPORT_ONLY): shown beside its baseline, never a failure
 */
export function compare(baseline, measured, budget = BUDGET, reportOnly = REPORT_ONLY, noise = {}) {
  const names = [...new Set([...Object.keys(baseline ?? {}), ...Object.keys(measured ?? {})])];
  return names.map((figure) => {
    const base = baseline?.[figure];
    const now = measured?.[figure];
    if (reportOnly.has(figure)) return { figure, base: typeof base === "number" ? base : null, now: typeof now === "number" ? now : null, budget: null, verdict: "report" };
    if (typeof base !== "number") return { figure, base: null, now: now ?? null, budget: null, verdict: "new" };
    if (typeof now !== "number") return { figure, base, now: null, budget: budgetOf(base, budget, noise?.[figure]), verdict: "missing" };
    const b = budgetOf(base, budget, noise?.[figure]);
    return { figure, base, now, budget: b, verdict: now > b ? "over" : "ok" };
  });
}

export const failing = (rows) => rows.filter((r) => r.verdict === "over" || r.verdict === "missing");

/** A second measurement of the failing figures: each keeps the lower of its two readings. */
export function retake(first, second, names) {
  const out = { ...first };
  for (const n of names) {
    const a = first?.[n];
    const b = second?.[n];
    out[n] = typeof a === "number" && typeof b === "number" ? Math.min(a, b) : (typeof b === "number" ? b : a);
  }
  return out;
}

/** Several runs' figures -> each figure's median (a baseline is recorded from BASELINE_RUNS runs). */
export function medianFigures(runs) {
  const out = {};
  for (const n of new Set(runs.flatMap((r) => Object.keys(r ?? {})))) {
    const xs = runs.map((r) => r?.[n]).filter((v) => typeof v === "number").sort((a, b) => a - b);
    if (!xs.length) continue;
    const m = xs.length % 2 ? xs[(xs.length - 1) / 2] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2;
    out[n] = Math.round(m * 10) / 10;
  }
  return out;
}
export const BASELINE_RUNS = 3;

/** Several runs' figures -> each figure's spread (max - min): its noise band. */
export function spreadFigures(runs) {
  const out = {};
  for (const n of new Set(runs.flatMap((r) => Object.keys(r ?? {})))) {
    const xs = runs.map((r) => r?.[n]).filter((v) => typeof v === "number");
    if (xs.length > 1) out[n] = Math.round((Math.max(...xs) - Math.min(...xs)) * 10) / 10;
  }
  return out;
}

/** The baseline file with this machine's entry set to `figures` (and their noise band, when known). */
export function withEntry(file, key, figures, date, noise) {
  return { ...(file ?? {}), [key]: { recorded: date, figures, ...(noise && Object.keys(noise).length ? { noise } : {}) } };
}

const fmt = (v) => (v == null ? "-" : String(v));
export function table(rows) {
  const head = ["figure", "baseline", "now", "budget", "verdict"];
  const body = rows.map((r) => [r.figure, fmt(r.base), fmt(r.now), fmt(r.budget), r.verdict === "ok" ? "ok" : r.verdict.toUpperCase()]);
  const w = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (cells) => "  " + cells.map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join("  ");
  return [line(head), line(w.map((n) => "-".repeat(n))), ...body.map(line)].join("\n");
}

/** B684 (the user 28.11, D0036: Mizar's footprint on the machine, not only its UI): the idle scene
 *  (scripts/perf/idle-ipc.mjs, six panes at rest) against ABSOLUTE budgets - the same on every
 *  machine, so no baseline: what a page at rest may ask its backend. Perf A had 4.4 calls/s, 1.6 git
 *  processes/s and a subagent read every 3 s; 1.12: 0.23 calls/s, no git, no subagent read. */
export const FOOTPRINT = {
  states: "scripts/perf/idle-ipc.mjs",
  json: "idle-ipc.json",
  idleSeconds: 30,
  maxCallsPerSec: 0.5,
  maxGitStatusPerSec: 0,
  /** commands a page at rest never sends */
  forbidden: /subagent|git_status|git_diff|session_changes|read_session_backlog/,
};

/** B684: what in an idle scene's result breaks the footprint budgets ([] = within). Pure. */
export function footprintVerdict(idle, f = FOOTPRINT) {
  if (!idle) return ["the idle scene wrote no figures"];
  const bad = [];
  if (!(idle.callsPerSec <= f.maxCallsPerSec)) bad.push(`IPC at rest ${idle.callsPerSec} calls/s (budget ${f.maxCallsPerSec})`);
  if (!(idle.gitStatusPerSec <= f.maxGitStatusPerSec)) bad.push(`git status at rest ${idle.gitStatusPerSec}/s (budget ${f.maxGitStatusPerSec})`);
  for (const [cmd, v] of Object.entries(idle.byCommand ?? {})) {
    if (f.forbidden.test(cmd) && v.calls > 0) bad.push(`${cmd} at rest: ${v.calls} call(s) (never at rest)`);
  }
  return bad;
}

function measureOne(dir, { states, json, cpu = 1 }) {
  return new Promise((done) => {
    mkdirSync(dir, { recursive: true });
    const logPath = join(dir, "gate.log");
    const out = createWriteStream(logPath, { flags: "a" });
    let text = "";
    // one command line through the shell (pnpm is a .cmd shim on Windows); the arguments are ours
    // one pass of the window scenario per run (its own medians would triple the time; the baseline is
    // the median of three runs and a miss is measured again)
    const env = { ...process.env, PERF_CPU: String(cpu), PERFW_RUNS: process.env.PERFW_RUNS ?? "1", IDLE_S: String(FOOTPRINT.idleSeconds) };
    const child = spawn(`pnpm gate --states ${states} --out "${dir}"`, { cwd: ROOT, shell: true, env });
    const take = (d) => { const s = d.toString(); text += s; out.write(s); };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("close", (code) => {
      out.end();
      const file = join(dir, json);
      const result = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
      done({ code: code ?? 1, logPath, result, text });
    });
  });
}

/** Every scenario in turn (one gate at a time); their figures merged. A scenario that fails or writes
 *  no figures fails the measurement, naming itself. */
async function measure(dir) {
  let figures = {};
  let logPath = join(dir, "gate.log");
  let text = "";
  for (const sc of SCENARIOS) {
    const r = await measureOne(sc.suffix ? join(dir, sc.suffix) : dir, sc);
    logPath = r.logPath;
    text += r.text;
    if (r.code !== 0 || !r.result) return { code: r.code || 1, logPath, result: null, text, failed: sc };
    const own = Object.entries(r.result.figures ?? {}).map(([k, v]) => [`${k}${sc.suffix ?? ""}`, v]);
    figures = { ...figures, ...Object.fromEntries(own) };
  }
  return { code: 0, logPath, result: { figures }, text };
}

async function main() {
  const update = process.argv.includes("--update-baseline");
  const key = machineKey();
  const dir = join(tmpdir(), "claude-launcher-perf-check", new Date().toISOString().replace(/[:.]/g, "-"));
  console.log(`perf-check: ${SCENARIOS.map((s) => s.states).join(" + ")} through the gate (port ${process.env.GATE_PORT || 14990}); machine "${key}"; output in ${dir}`);
  // `pnpm build:exe` leaves a dist/ with the maintainer's flight recorder in it, which measures every pane in
  // every frame of the first seconds: idle read 204 ms/s for 12 (twice taken for a fault of the app)
  const env = { ...process.env };
  delete env.MIZAR_FLIGHT_RECORDER;
  if (spawnSync("pnpm build", { cwd: ROOT, env, shell: true, stdio: ["ignore", "ignore", "inherit"] }).status !== 0) {
    console.log("perf-check: FAILED - pnpm build failed");
    process.exit(1);
  }
  const run1 = await measure(join(dir, "run1"));
  if (run1.code !== 0 || !run1.result) {
    console.log(`perf-check: FAILED - the gate run of ${run1.failed?.states ?? STATES_FILE} ${run1.code !== 0 ? `exited ${run1.code}` : `wrote no ${run1.failed?.json ?? "perf9.json"}`}; log: ${run1.logPath}`);
    process.exit(1);
  }
  let measured = run1.result.figures;
  const file = existsSync(BASELINE_FILE) ? JSON.parse(readFileSync(BASELINE_FILE, "utf8")) : {};
  const entry = file[key];
  const today = new Date().toISOString().slice(0, 10);
  if (update || !entry) {
    // one run is noise (the toggle figures read 122 ms and 244 ms on the same build): the median of three
    const runs = [measured];
    for (let i = 2; i <= BASELINE_RUNS; i++) {
      const r = await measure(join(dir, `run${i}`));
      if (r.code === 0 && r.result) runs.push(r.result.figures);
      else console.log(`perf-check: run ${i} failed (log: ${r.logPath}); left out of the baseline`);
    }
    measured = medianFigures(runs);
    writeFileSync(BASELINE_FILE, JSON.stringify(withEntry(file, key, measured, today, spreadFigures(runs)), null, 2) + "\n");
    console.log(table(compare(entry?.figures ?? {}, measured)));
    console.log(`perf-check: pass, baseline ${entry ? "updated" : "recorded (none for this machine yet)"} from the median of ${runs.length} run(s) for "${key}" in scripts/perf/baseline.json - commit it`);
    return;
  }
  let rows = compare(entry.figures, measured, BUDGET, REPORT_ONLY, entry.noise);
  const first = failing(rows);
  if (first.length) {
    console.log(table(rows));
    console.log(`perf-check: ${first.map((r) => r.figure).join(", ")} past budget - measuring again once`);
    const run2 = await measure(join(dir, "run2"));
    if (run2.code === 0 && run2.result) {
      for (const r of first) console.log(`  ${r.figure}: ${fmt(measured[r.figure])} then ${fmt(run2.result.figures[r.figure])} (the lower one counts)`);
      measured = retake(measured, run2.result.figures, first.map((r) => r.figure));
      rows = compare(entry.figures, measured, BUDGET, REPORT_ONLY, entry.noise);
    } else console.log(`perf-check: the second run failed (log: ${run2.logPath}); the first reading stands`);
  }
  console.log(table(rows));
  const bad = failing(rows);
  if (bad.length) {
    console.log(`perf-check: FAILED, ${bad.length} figure(s) over budget (twice): ${bad.map((r) => r.figure).join(", ")} - baseline from ${entry.recorded}; log: ${run1.logPath}`);
    process.exit(1);
  }
  // B684: the footprint at rest, against its absolute budgets (a miss is measured again once)
  let idle = await measureOne(join(dir, "idle"), FOOTPRINT);
  let over = footprintVerdict(idle.result);
  if (over.length) {
    console.log(`perf-check: footprint at rest over budget (${over.join("; ")}) - measuring again once`);
    idle = await measureOne(join(dir, "idle2"), FOOTPRINT);
    over = footprintVerdict(idle.result);
  }
  if (over.length) {
    console.log(`perf-check: FAILED, the footprint at rest (twice): ${over.join("; ")}; log: ${idle.logPath}`);
    process.exit(1);
  }
  console.log(`perf-check: footprint at rest within budget (${idle.result.callsPerSec} IPC calls/s, no git, no subagent read)`);
  const reported = rows.filter((r) => r.verdict === "report").length;
  console.log(`perf-check: pass, ${rows.filter((r) => r.verdict === "ok").length} figure(s) within budget (baseline from ${entry.recorded}, +${BUDGET.pct * 100} %, at least +${BUDGET.absMs} ms and ${NOISE_FACTOR}x its recorded spread)${reported ? `; ${reported} report-only` : ""}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
