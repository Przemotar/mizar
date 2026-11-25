#!/usr/bin/env node
/**
 * nightly.mjs (`pnpm nightly`) — the whole regression surface of this repository as ONE command.
 *
 * WHY IT EXISTS. The launcher's gates are all here already (`verify`, `cargo test`, `gate`,
 * `accept`, the perf harness, the CC-shape drift smoke, `export:check`), and every one of them was
 * run by hand, in a different order, by whoever remembered it. A gate nobody runs is not a gate.
 * This file fixes the order, runs each step ONE AT A TIME under `nice -n 19` (running two of them
 * in parallel once pushed the machine to load 37 and froze the launcher that was being tested),
 * and prints ONE table: step · result · key number · seconds.
 *
 * WHAT IT NEVER DOES. It never silences a red. A failing step keeps its exit code, the run exits
 * non-zero, and a `CARD:` line per red step says what to fix — the line is meant to be pasted
 * straight into a work card.
 *
 * COST. `accept` builds a release bundle and, with `--send`, spends ONE model turn. Without
 * `--send` the send leg is reported as SKIPPED — and a SKIP is never a pass.
 *
 *   node scripts/nightly.mjs [--send] [--only <fragment>] [--list] [--keep-dist]
 *
 *   --send        run `accept` with its real-send leg (one model turn, the owner's quota)
 *   --only <f>    run only the steps whose name contains <f> (repeatable)
 *   --list        print the plan and exit, running nothing
 *   --keep-dist   skip the frontend build (a `dist/` you just built yourself)
 *
 * Exit codes: 0 every step that ran passed · 1 at least one step failed.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ratchet } from "./perf-ratchet.mjs";

const LAUNCHER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const values = (n) => argv.reduce((a, v, i) => (v === `--${n}` && argv[i + 1] ? [...a, argv[i + 1]] : a), []);

const SEND = flag("send");
const ONLY = values("only");
const REPORT_DIR = join(LAUNCHER, "nightly");
const PERF_FIXTURE = "tests/fixtures/transcript-shapes.jsonl";
const PERF_OUT = join(REPORT_DIR, ".perf-last.json");
const THRESHOLDS = join(LAUNCHER, "tests/perf/thresholds.json");
/** A step that has not printed anything for this long is hung, not slow. */
const STEP_TIMEOUT_MS = 30 * 60 * 1000;
/** How long the perf step waits for the machine to cool down, and how often it looks. */
const SETTLE_MAX_MS = 10 * 60 * 1000;
const SETTLE_POLL_MS = 15 * 1000;
/** Runs per pane count. The verdict is the median of these — one run is not a measurement. */
const PERF_REPEATS = 3;

// ---------------------------------------------------------------- running one step
/** Run `nice -n 19 <cmd> <args>`, tee its output, return { code, out, seconds, timedOut }. */
function run(cmd, args, cwd = LAUNCHER) {
  return new Promise((done) => {
    const t0 = Date.now();
    const child = spawn("nice", ["-n", "19", cmd, ...args], { cwd, env: process.env });
    let out = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, STEP_TIMEOUT_MS);
    const tee = (chunk) => {
      const s = chunk.toString();
      out += s;
      process.stdout.write(s);
    };
    child.stdout.on("data", tee);
    child.stderr.on("data", tee);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code: timedOut ? 124 : (code ?? 1), out, seconds: +((Date.now() - t0) / 1000).toFixed(1), timedOut });
    });
  });
}

/** Last capture-group match of a global regex, or null. Gates print their totals at the END. */
const lastMatch = (out, re) => {
  let m;
  let last = null;
  while ((m = re.exec(out)) !== null) last = m;
  return last;
};

// ---------------------------------------------------------------- the perf step
/**
 * The perf harness has no opinion of its own: it prints numbers. The thresholds live in
 * `tests/perf/thresholds.json` (measured on a real machine, +25 %, with the date) and THIS is the
 * function that turns a number into a verdict. A missing thresholds file is a RED, not a pass — a
 * comparison that could not be made proves nothing.
 */
/**
 * T1894: the 1-minute load average, or null where the OS has none. Node's `os.loadavg()` returns
 * [0, 0, 0] on Windows, and a 0 read as "quiet machine" let every run through the load guard.
 */
function load1Now() {
  return process.platform === "win32" ? null : +loadavg()[0].toFixed(2);
}

/** R37: the same step for the LONG synthetic transcript (tests/fixtures/transcript-long-synthetic.jsonl,
 *  written by scripts/gen-perf-fixture.mjs) - its budgets are `long.cases` in the thresholds file. */
const PERF_LONG = { fixture: "tests/fixtures/transcript-long-synthetic.jsonl", panes: "1,4,6", section: "long", out: join(REPORT_DIR, ".perf-long-last.json"), repeats: 1 };

async function perfStep(opts = {}) {
  const fixture = opts.fixture ?? PERF_FIXTURE;
  const panesArg = opts.panes ?? "1,2,4";
  const out = opts.out ?? PERF_OUT;
  const repeats = opts.repeats ?? PERF_REPEATS;
  // The step before this one built a release bundle, so the box is still hot when perf starts.
  // Waiting for it to cool is cheaper than throwing the measurement away — and if it never cools,
  // the load ceiling below turns the result into an INCONCLUSIVE instead of a made-up verdict.
  const ceiling = existsSync(THRESHOLDS) ? (JSON.parse(readFileSync(THRESHOLDS, "utf8")).max_load1 ?? Infinity) : Infinity;
  for (let waited = 0; (load1Now() ?? 0) > ceiling && waited < SETTLE_MAX_MS; waited += SETTLE_POLL_MS) {
    if (waited === 0) console.log(`· perf: waiting for the machine to settle (load ${load1Now()} > ${ceiling}) …`);
    await new Promise((r) => setTimeout(r, SETTLE_POLL_MS));
  }
  // MEASURED, s842: the same code and the same fixture read 2.4 ms/s at load ~3 and 3.9 ms/s at
  // load 6.1 — the harness runs under `nice`, but CDP's ScriptDuration still competes for cores.
  // So a number taken on a busy machine is not evidence about the code, in either direction.
  // Read BEFORE the harness starts: read afterwards it reports the load the harness itself made
  // (three headless Chromium instances at four panes — 15.26 on the first run that tried it).
  const load1 = load1Now();
  const loadText = load1 === null ? "n/a (no load average on Windows)" : String(load1);
  const r = await run("node", [
    "scripts/perf-harness.mjs",
    "--fixture", fixture,
    "--panes", panesArg,
    "--repeats", String(repeats),
    "--expand-diffs",
    "--label", "nightly",
    "--out", out,
  ]);
  if (r.code !== 0) return { ...r, key: "harness failed" };
  if (!existsSync(THRESHOLDS)) {
    return { ...r, code: 1, key: "no thresholds file", extra: `missing ${THRESHOLDS}` };
  }
  const spec = JSON.parse(readFileSync(THRESHOLDS, "utf8"));
  const measured = JSON.parse(readFileSync(out, "utf8")).results;
  const cases = opts.section === "long" ? spec.long?.cases ?? {} : spec.cases;
  // Over the ceiling the step is INCONCLUSIVE: it does not pass, it does not accuse the code, and
  // the run still exits non-zero, because a nightly is meant to run when nobody is working.
  // One run per pane count is not a measurement, so the verdict is taken on the MEDIAN of
  // `--repeats` runs: the median survives one unlucky run, which a min would reward and a max
  // would punish.
  const median = (xs) => {
    const v = xs.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
    return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : +(((v[v.length / 2 - 1] + v[v.length / 2]) / 2).toFixed(1))) : null;
  };
  const byPanes = new Map();
  for (const res of measured) {
    if (!byPanes.has(res.panes)) byPanes.set(res.panes, []);
    byPanes.get(res.panes).push(res);
  }
  const rows = [];
  let worst = 0;
  let breached = 0;
  const seenByPanes = new Map();
  for (const [panes, runs] of byPanes) {
    const res = { panes, samples: runs.length };
    const c = cases[String(res.panes)];
    if (!c) {
      rows.push(`  ?  ${res.panes} pane(s): no threshold entry — nothing was compared`);
      breached += 1;
      continue;
    }
    const seen = {
      idleScriptMsPerSec: median(runs.map((x) => x.idle.scriptMsPerSec)),
      scrollP95Ms: median(runs.map((x) => x.scroll?.p95Ms ?? null)),
      longFramePct: median(runs.map((x) => x.scroll?.longFramePct ?? null)),
      documentNodes: median(runs.map((x) => x.documentNodes)),
      // T1882: component renders during the scroll — a count, machine-independent, so it carries a
      // tight budget that ratchets down (scripts/perf-ratchet.mjs).
      scrollRenders: median(runs.map((x) => x.counts?.scroll?.renders ?? null)),
    };
    seenByPanes.set(panes, seen);
    for (const [metric, limit] of Object.entries(c)) {
      const v = seen[metric];
      if (v === null || v === undefined) {
        rows.push(`  ?  ${res.panes}p ${metric}: not measured on this run — nothing was compared`);
        breached += 1;
        continue;
      }
      const pct = limit.max === 0 ? Infinity : Math.round((v / limit.max) * 100);
      const over = v > limit.max;
      // `gate: false` = REPORTED, never a verdict. See `_reported` in the thresholds file: the
      // metric moved 7.8 → 13.5 between two runs of the same commit at the same load, so a red
      // from it would say nothing, and a gate that flaps is a gate people learn to ignore.
      if (limit.gate === false) {
        rows.push(
          `  ·  ${res.panes}p ${metric}: median ${v} of ${res.samples} (reported only; ref ${limit.measured} on ${spec.measured_on})${over ? " — ABOVE the reference" : ""}`,
        );
        continue;
      }
      worst = Math.max(worst, Number.isFinite(pct) ? pct : 1000);
      if (over) breached += 1;
      rows.push(
        `  ${over ? "✗" : "✓"}  ${res.panes}p ${metric}: median ${v} of ${res.samples} (max ${limit.max}, baseline ${limit.measured} on ${limit.measured_on ?? spec.measured_on}) — ${Number.isFinite(pct) ? pct : "∞"} % of budget`,
      );
    }
  }
  console.log(`\n— perf vs tests/perf/thresholds.json (measured ${spec.measured_on}, margin +${Math.round(spec.margin * 100)} %, load ${loadText} / ceiling ${spec.max_load1}) —`);
  for (const row of rows) console.log(row);
  if (load1 === null) {
    console.log("  ·  load guard N/A: Windows has no load average, so a busy machine is not caught here. Timing metrics are only as good as how quiet the box was.");
  } else if (load1 > spec.max_load1) {
    console.log(`  !  load ${load1} is over the ceiling ${spec.max_load1} — these numbers say nothing about the code.`);
    return {
      ...r,
      code: 1,
      inconclusive: true,
      key: `INCONCLUSIVE (load ${load1} > ${spec.max_load1})`,
      extra: `  !  1-minute load was ${load1}, ceiling ${spec.max_load1}. ${breached} metric(s) were over budget, and on a machine this busy that is not attributable to the code. Re-run \`pnpm nightly --only perf\` on a quiet machine before filing anything.`,
    };
  }
  // T1882: a green run on a quiet machine that beat a ratcheting count keeps the gain — the file
  // is rewritten with the new medians, and the diff is the record of the tightening.
  if (!breached && opts.section !== "long") {
    const { spec: tightened, changes } = ratchet(spec, seenByPanes, new Date().toISOString().slice(0, 10));
    if (changes.length) {
      writeFileSync(THRESHOLDS, JSON.stringify(tightened, null, 2) + "\n");
      for (const c of changes) console.log(`  ↓  ratcheted ${c}`);
    }
  }
  return {
    ...r,
    code: breached ? 1 : 0,
    key: (breached ? `${breached} over budget (worst ${worst} %)` : `worst ${worst} % of budget`) + ` @ load ${loadText}`,
    extra: breached ? rows.filter((x) => x.includes("✗") || x.includes("?")).join("\n") : null,
  };
}

// ---------------------------------------------------------------- the plan
const STEPS = [
  {
    name: "build",
    what: "frontend bundle (`dist/`, what the gate and the perf harness serve)",
    skip: () => (flag("keep-dist") ? "--keep-dist" : null),
    exec: () => run("npx", ["vite", "build"]),
    key: (o) => {
      const m = lastMatch(o, /built in ([\d.]+\s?m?s)/g);
      return m ? `vite ${m[1]}` : null;
    },
    card: "the frontend does not build — nothing below this line was measured on current code.",
  },
  {
    name: "verify",
    what: "`pnpm verify` — lint · tsc · vitest · cargo fmt · clippy · identity",
    exec: () => run("pnpm", ["verify"]),
    key: (o) => {
      const t = lastMatch(o, /Tests\s+(\d+) passed/g);
      return t ? `${t[1]} vitest tests` : null;
    },
    card: "lint, types, unit tests, Rust formatting, clippy or the identity gate is red — the first ✗ above names the file.",
  },
  {
    name: "cargo-test",
    what: "`cargo test --all-targets` in `src-tauri/`",
    exec: () => run("cargo", ["test", "--all-targets"], join(LAUNCHER, "src-tauri")),
    key: (o) => {
      let n = 0;
      let m;
      const re = /test result: ok\. (\d+) passed/g;
      while ((m = re.exec(o)) !== null) n += Number(m[1]);
      return n ? `${n} rust tests` : null;
    },
    card: "a Rust test failed — the backend is the half no frontend gate can see.",
  },
  {
    name: "gate",
    what: "`pnpm gate` — render-audit: every UX state renders, WCAG contrast scan",
    exec: () => run("pnpm", ["gate"]),
    key: (o) => {
      const ok = (o.match(/^✓ \d\d-/gm) ?? []).length;
      const bad = (o.match(/^✗ \d\d-/gm) ?? []).length;
      return ok + bad ? `${ok}/${ok + bad} states ok` : null;
    },
    card: "a UX state crashed, threw, or lost dark-theme contrast — open the PNG under `screenshots/render-audit/`.",
  },
  {
    name: "accept",
    what: SEND
      ? "`node e2e/accept.mjs` — audit bundle, real session, resume-composer WITH a real send"
      : "`node e2e/accept.mjs --no-send` — audit bundle, real session, no-quota shape gate (send leg SKIPPED)",
    exec: () => run("node", ["e2e/accept.mjs", ...(SEND ? [] : ["--no-send"])]),
    // accept prints every step twice — live, then again under "— acceptance lines —". Count the
    // SUMMARY block only: a run that died early never reaches it, and 3/6 of a half-printed list
    // would be a made-up number.
    key: (o) => {
      const i = o.lastIndexOf("— acceptance lines —");
      if (i < 0) return "no summary block (died early)";
      const tail = o.slice(i);
      const pass = (tail.match(/^PASS {2}/gm) ?? []).length;
      const fail = (tail.match(/^FAIL {2}/gm) ?? []).length;
      return pass + fail ? `${pass}/${pass + fail} steps` : null;
    },
    card: "the acceptance recipe failed — the launcher does not survive being built, started and driven end to end.",
  },
  {
    name: "perf",
    what: `perf harness on ${PERF_FIXTURE} at 1/2/4 panes, against tests/perf/thresholds.json`,
    exec: perfStep,
    key: (_o, r) => r.key ?? null,
    card: "a perf budget was exceeded, or the machine was too busy for the numbers to mean anything (the step says which) — the per-metric lines above say which pane count and by how much; the fix is a profile (`scripts/perf-harness.mjs --profile`), not a threshold bump.",
  },
  {
    name: "perf-long",
    what: `R37: perf harness on the LONG synthetic transcript at 1/4/6 panes, against thresholds.json long.cases`,
    exec: () => perfStep(PERF_LONG),
    key: (_o, r) => r.key ?? null,
    card: "a perf budget on the long transcript was exceeded - the scroll and idle cost of a real-size session; profile with `scripts/perf-harness.mjs --fixture tests/fixtures/transcript-long-synthetic.jsonl --profile`.",
  },
  {
    name: "drift",
    what: "`node e2e/tui-drift-smoke.mjs` — Claude Code's own TUI shapes still parse",
    exec: () => run("node", ["e2e/tui-drift-smoke.mjs"]),
    key: (o) => (/^TUI-DRIFT: green/m.test(o) ? "green" : /^TUI-DRIFT:/m.test(o) ? "drifted" : null),
    card: "Claude Code moved under us — a captured TUI surface no longer parses, or a CC-owned anchor is gone. Re-capture the fixture on the installed version.",
  },
  {
    name: "export-check",
    what: "`pnpm export:check` — every tracked path is whitelisted or explicitly deferred",
    exec: () => run("pnpm", ["export:check"]),
    key: (o) => {
      const m = lastMatch(o, /(\d+) path\(s\) on the whitelist/g);
      return m ? `${m[1]} paths` : null;
    },
    card: "a tracked file is neither whitelisted nor deferred — decide before it ships, in `PUBLISH-WHITELIST.md`.",
  },
];

const plan = STEPS.filter((s) => ONLY.length === 0 || ONLY.some((f) => s.name.includes(f)));

if (flag("list")) {
  console.log(`nightly plan (${plan.length} step(s), sequential, nice -n 19):\n`);
  for (const s of plan) console.log(`  ${s.name.padEnd(13)} ${s.what}`);
  console.log(SEND ? "\n--send: accept spends ONE model turn." : "\n(no --send: accept's real-send leg is SKIPPED — a SKIP is not a pass.)");
  process.exit(0);
}

// ---------------------------------------------------------------- the run
const started = new Date();
/** LOCAL date and time: a run started at 23:10 belongs to that evening's report, not to tomorrow's. */
const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString();
console.log(`nightly: ${plan.length} step(s), one at a time, nice -n 19 — started ${local(started).slice(0, 19).replace("T", " ")}\n`);
const rows = [];
for (const s of plan) {
  const skipped = s.skip?.();
  if (skipped) {
    rows.push({ name: s.name, result: "SKIP", key: skipped, seconds: 0, card: null });
    console.log(`\n══ ${s.name} — SKIPPED (${skipped})\n`);
    continue;
  }
  console.log(`\n══ ${s.name} — ${s.what}\n`);
  const r = await s.exec();
  const ok = r.code === 0;
  rows.push({
    name: s.name,
    result: r.timedOut ? "TIMEOUT" : ok ? "ok" : r.inconclusive ? "INCONCLUSIVE" : `RED (exit ${r.code})`,
    key: s.key(r.out, r) ?? "—",
    seconds: r.seconds,
    card: ok ? null : s.card,
    extra: r.extra ?? null,
  });
  console.log(`\n── ${s.name}: ${ok ? "ok" : r.inconclusive ? "INCONCLUSIVE" : `RED (exit ${r.code})`} in ${r.seconds}s\n`);
}

// ---------------------------------------------------------------- the table
const red = rows.filter((r) => r.result !== "ok" && r.result !== "SKIP");
const inconclusive = red.filter((r) => r.result === "INCONCLUSIVE").length;
const failed = red.length - inconclusive;
// An INCONCLUSIVE is not a red and not a green: the evidence is missing. It still exits non-zero.
const verdict = red.length
  ? `**${[failed ? `${failed} RED` : null, inconclusive ? `${inconclusive} INCONCLUSIVE` : null].filter(Boolean).join(" + ")}**`
  : "**green**";
const total = rows.reduce((a, r) => a + r.seconds, 0);
const table = [
  "| step | result | key number | seconds |",
  "|---|---|---|---|",
  ...rows.map((r) => `| ${r.name} | ${r.result} | ${r.key} | ${r.seconds} |`),
  `| **total** | ${verdict} | ${plan.length} step(s) | **${total.toFixed(1)}** |`,
].join("\n");

const cards = red.map((r) => `CARD: ${r.name} — ${r.card}${r.extra ? `\n${r.extra}` : ""}`);

console.log(`\n### nightly ${local(started).slice(0, 16).replace("T", " ")}\n`);
console.log(table);
if (cards.length) {
  console.log("");
  for (const c of cards) console.log(c);
}

const date = local(started).slice(0, 10);
const report = [
  `# nightly — ${date}`,
  "",
  `Started ${local(started).slice(0, 19).replace("T", " ")} (local) · ${SEND ? "`--send` (one model turn)" : "no `--send` (accept's real-send leg SKIPPED — a SKIP is not a pass)"}`,
  ONLY.length ? `Filtered: \`--only ${ONLY.join(" --only ")}\` — the steps not listed below were NOT run.` : "",
  "",
  table,
  "",
  ...(cards.length ? ["## Cards", "", "```text", ...cards, "```"] : ["Every step that ran was green."]),
  "",
].join("\n");

mkdirSync(REPORT_DIR, { recursive: true });
writeFileSync(join(REPORT_DIR, `${date}.md`), report);
writeFileSync(join(REPORT_DIR, "latest.md"), report);
console.log(`\nwritten: nightly/${date}.md + nightly/latest.md`);

process.exit(red.length ? 1 : 0);
