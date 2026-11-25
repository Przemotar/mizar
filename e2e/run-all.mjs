#!/usr/bin/env node
// T1714 (s829) — `pnpm e2e`: the one command that runs this app's live probes and prints one
// table you can read in five seconds.
//
// WHY A RUNNER AT ALL. Five probe files had accumulated, each with its own flags, its own
// platform assumptions and its own idea of what "running" means (one REQUIRES a live launcher,
// three refuse to start if one exists). Knowing which to run, in which order, on which OS, was
// undocumented knowledge held by whoever wrote them. Undocumented knowledge is how a suite stops
// being run.
//
// THE HONESTY RULES THIS RUNNER FOLLOWS — they are the point of it, not decoration:
//
//   1. A PROBE THAT CANNOT RUN IS A SKIP WITH A REASON, NEVER A PASS. Wrong OS, no binary built,
//      an instance already running: each prints the precondition that failed, in words that say
//      what to do about it. Silent skipping is how a green suite comes to mean nothing.
//   2. THE VERDICT COMES FROM THE OUTPUT, NOT ONLY FROM THE EXIT CODE. A probe that exits 0
//      without printing a verdict line is INCONCLUSIVE — it is treated as a failure, because an
//      exit code is a claim and the printed verdict is the evidence. (This repo has the scar:
//      a smoke that read `pgrep`'s own argument-parsing error as "the process is gone".)
//   3. NOTHING HERE SPENDS THE OWNER'S QUOTA BY DEFAULT. Probes that boot a real model session
//      are opt-in (`--with-spawn`), and this runner never passes it.
//
// Usage:
//   pnpm e2e                 run everything runnable on this machine, print the table
//   pnpm e2e --strict        additionally FAIL if anything was skipped (use in a release gate)
//   pnpm e2e --only scroll   run one probe by name fragment
//   pnpm e2e --list          print the plan and exit, running nothing
//   pnpm e2e --selftest      additionally run the runner's own canary (proves the reporting path;
//                            `--selftest-fail` makes it FAIL on purpose, `--selftest-silent` makes
//                            it exit 0 with no verdict — the INCONCLUSIVE case of rule 2)
//   pnpm e2e --no-spawn      forwarded to smoke-mac: skip the one step that can start a real
//                            `claude` session, reported as a SKIP with its reason (D4, s829 — the
//                            macOS gate was unrunnable during a usage freeze, which is exactly
//                            when a cheap gate is worth most)
//
// Exit 0 = every probe that RAN passed. Non-zero = at least one failed, was inconclusive, or
// (with --strict) was skipped. A probe this OS cannot run by design is N/A: never a pass, never a
// strict failure (T1856 row 6).

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { naLabel, runAllOutcome } from "./verdict.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const val = (f, d = null) => {
  const i = argv.indexOf(`--${f}`);
  return i > -1 && argv[i + 1] ? argv[i + 1] : d;
};
const STRICT = has("strict");
const ONLY = val("only");
/** T1714 — include the runner's own canary (see the `selftest` entry in PROBES). */
const SELFTEST = has("selftest") || has("selftest-fail") || has("selftest-silent");
const IS_WIN = process.platform === "win32";
const IS_MAC = process.platform === "darwin";

/** Where a built launcher binary would be. Release first — that is what the probes drive. */
const EXE_CANDIDATES = IS_WIN
  ? [
      join(ROOT, "src-tauri", "target", "release", "claude-launcher.exe"),
      join(ROOT, "src-tauri", "target", "debug", "claude-launcher.exe"),
    ]
  : [
      join(ROOT, "src-tauri", "target", "release", "claude-launcher"),
      join(ROOT, "src-tauri", "target", "debug", "claude-launcher"),
    ];
const EXE = EXE_CANDIDATES.find(existsSync) ?? null;

/** Is a launcher already up? Answered by its own backend port, the same oracle smoke-mac uses. */
async function launcherIsRunning() {
  // s839: /orchestrator/health is the one route that answers without the per-launch token - it
  // says only that a launcher is there, which is exactly what this asks.
  const r = await fetch("http://127.0.0.1:1436/orchestrator/health").catch(() => null);
  return !!(r && r.ok);
}

/**
 * The plan. `needs` is evaluated per run and returns null when the probe can go, or the reason it
 * cannot — phrased as an instruction, because the reader of this table is the person who has to
 * fix it. T1856 row 6: a probe this OS cannot run BY DESIGN returns `{ na: reason }` instead - it
 * is reported as `N/A (this OS: reason)`, and `--strict` does not fail on it (`e2e/verdict.mjs`).
 */
const CDP_NA = `${process.platform}: CDP is unavailable; Tauri uses WKWebView on macOS, which does not speak it`;
const PROBES = [
  {
    // T1714 (s847) — the runner's own canary, and the only probe whose OUTCOME is an input.
    // Off unless asked, because it asserts nothing about the app; on when asked, it proves the
    // two halves of this runner's acceptance on any machine: exit 0 with a named PASS, and
    // non-zero with a NAMED failing probe (`--selftest-fail`). Before it, the failure path could
    // only be exercised by breaking a real probe by hand — which is why it never was.
    name: "selftest",
    file: "selftest-probe.mjs",
    what: "the runner's own reporting path (asserts nothing about the app)",
    args: () => (has("selftest-fail") ? ["--fail"] : has("selftest-silent") ? ["--silent"] : []),
    needs: () =>
      SELFTEST ? null : "not asked for — `pnpm e2e --selftest` runs the runner's own canary",
  },
  {
    name: "smoke-mac",
    file: "smoke-mac.mjs",
    what: "backend + T1411 occupancy guard + PTY/FENCE ① log assertions (macOS)",
    /** The only flag this runner forwards. It can only ever make a probe do LESS. */
    args: () => (has("no-spawn") ? ["--no-spawn"] : []),
    needs: ({ running }) =>
      !IS_MAC
        ? { na: `${process.platform}: macOS only; on Windows the CDP smoke covers this` }
        : !running
          ? `start the launcher first: ${EXE ?? "build it with `pnpm tauri build`"} (the probe reads its live backend)`
          : null,
  },
  {
    name: "smoke",
    file: "smoke.mjs",
    what: "DOM render, model chip, pane assertions over CDP",
    needs: ({ running }) =>
      !IS_WIN
        ? { na: CDP_NA }
        : !EXE
          ? "no launcher binary built — run `pnpm tauri build` first"
          : running
            ? "a launcher instance is already running — close it (this probe starts its own and will not touch yours)"
            : null,
  },
  {
    name: "lifecycle",
    file: "lifecycle-probe.mjs",
    what: "GATE: window closes on WM_CLOSE, zero ACL denials, no orphaned claude child",
    needs: ({ running }) =>
      !IS_WIN
        ? { na: CDP_NA }
        : !EXE
          ? "no launcher binary built — run `pnpm tauri build` first"
          : running
            ? "a launcher instance is already running — close it"
            : null,
  },
  {
    name: "scroll",
    file: "scroll-probe.mjs",
    what: "render-drift after a wheel stop, on a fixture with real assistant + tool messages",
    needs: ({ running }) =>
      !IS_WIN
        ? { na: CDP_NA }
        : !EXE
          ? "no launcher binary built — run `pnpm tauri build` first"
          : running
            ? "a launcher instance is already running — close it"
            : null,
  },
  {
    // s836 point A: the regression that shipped - the submit gate could not read claude's screen,
    // so no composer message was ever written. This probe boots the REAL cli under a PTY and
    // checks the shapes the gate depends on, which is the class of check the six green unit tests
    // could not be (their fixtures were hand-written).
    name: "resume-composer",
    file: "resume-composer-probe.mjs",
    what: "GATE: the submit-readiness shapes, against the installed `claude` (no quota)",
    args: () => ["--dir", ROOT],
    needs: () =>
      resumeComposerSkip(
        process.platform,
        () => spawnSync("which", ["claude"], { encoding: "utf8" }).status === 0,
      ),
  },
  {
    name: "close-guard",
    file: "close-guard-probe.mjs",
    what: "evidence collector for the close path (always exits 0 — read its output, it is not a gate)",
    gate: false,
    needs: ({ running }) =>
      !IS_WIN
        ? { na: CDP_NA }
        : !EXE
          ? "no launcher binary built — run `pnpm tauri build` first"
          : running
            ? "a launcher instance is already running — close it"
            : null,
  },
];

/**
 * T1822 B2 row 5 (s849): when may `resume-composer` run? The same answer `accept.mjs` acts on.
 * On Windows the probe's fixture shape gates run and only its live-capture step SKIPs itself
 * (no `script` PTY recorder) - so the runner plans it instead of skipping the whole probe, which
 * reported "nothing ran" for 7 gates that pass. Elsewhere the live capture needs `claude` on PATH.
 */
export function resumeComposerSkip(platform, claudeOnPath) {
  if (platform === "win32") return null;
  return claudeOnPath()
    ? null
    : "`claude` is not on PATH — the probe reads the real CLI's screen, it has nothing to read without it";
}

/** A printed verdict, not just an exit code. Absent = INCONCLUSIVE (see honesty rule 2). */
export const VERDICT_RE = /(ALL EXECUTED ASSERTIONS PASS|\bPASS\b|\bFAIL\b|\d+ FAILED)/;

/**
 * Honesty rule 2, as one pure function so it can be tested without spawning anything.
 * Exported and unit-tested in `src/lib/__tests__/e2e-runner-verdict.test.ts` — the runner's own
 * verdict logic is the last place that may be taken on trust.
 */
export function classifyProbeResult({ exitCode, output, gate = true, timedOut = false }) {
  if (timedOut) return { status: "FAIL", detail: "timed out after 5 min" };
  // An evidence collector's exit code says nothing by design; report it as collected.
  if (gate === false) return { status: "INFO", detail: "evidence only — read the output above" };
  if (!VERDICT_RE.test(output ?? "")) {
    return { status: "INCONCLUSIVE", detail: `exit ${exitCode} but the probe printed no verdict line` };
  }
  return exitCode === 0
    ? { status: "PASS", detail: "" }
    : { status: "FAIL", detail: `exit ${exitCode}` };
}

function runProbe(probe) {
  const started = Date.now();
  const res = spawnSync(process.execPath, [join(HERE, probe.file), ...(probe.args?.() ?? [])], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 5 * 60_000,
  });
  const out = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  process.stdout.write(out.replace(/^/gm, "    │ "));
  const verdict = classifyProbeResult({
    exitCode: res.status,
    output: out,
    gate: probe.gate,
    timedOut: res.error?.code === "ETIMEDOUT",
  });
  return { ...verdict, secs, out };
}

async function main() {
  const running = await launcherIsRunning();
  const ctx = { running };
  const plan = PROBES.filter((p) => !ONLY || p.name.includes(ONLY)).map((p) => ({
    ...p,
    skip: p.needs(ctx),
  }));

  console.log(`claude-launcher e2e — ${process.platform} · binary: ${EXE ?? "NOT BUILT"} · launcher running: ${running ? "yes" : "no"}`);
  if (ONLY) console.log(`  (filtered to probes matching "${ONLY}")`);
  console.log("");

  if (has("list")) {
    for (const p of plan) {
      const label = p.skip?.na ? "N/A " : p.skip ? "SKIP" : "RUN ";
      console.log(`  ${label}  ${p.name.padEnd(12)} ${p.skip?.na ? naLabel(p.skip.na) : (p.skip ?? p.what)}`);
    }
    process.exit(0);
  }

  const results = [];
  for (const p of plan) {
    if (p.skip?.na) {
      console.log(`  N/A   ${p.name} — ${naLabel(p.skip.na)}`);
      results.push({ name: p.name, status: "N/A", detail: naLabel(p.skip.na), secs: "0.0" });
      continue;
    }
    if (p.skip) {
      console.log(`  SKIP  ${p.name} — ${p.skip}`);
      results.push({ name: p.name, status: "SKIP", detail: p.skip, secs: "0.0" });
      continue;
    }
    console.log(`  RUN   ${p.name} — ${p.what}`);
    const r = runProbe(p);
    console.log(`  ${r.status.padEnd(12)} ${p.name} (${r.secs}s)${r.detail ? ` — ${r.detail}` : ""}\n`);
    results.push({ name: p.name, ...r });
  }

  console.log("\n  ── summary ────────────────────────────────────────────────");
  for (const r of results) {
    console.log(`  ${r.status.padEnd(13)} ${r.name.padEnd(13)} ${r.secs.padStart(6)}s  ${r.detail ?? ""}`);
  }

  const outcome = runAllOutcome(results, { strict: STRICT });
  console.log("");
  console.log(`  ${outcome.line}`);
  process.exit(outcome.exitCode);
}

// Only run when invoked as a script — importing this file (the verdict test does) must not
// start probing the machine.
if (process.argv[1] && process.argv[1].endsWith("run-all.mjs")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
