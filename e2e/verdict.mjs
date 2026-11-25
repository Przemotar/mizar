// T1856 row 6 (s850) - the e2e verdict rules shared by `accept.mjs` and `run-all.mjs`, as pure
// functions so they are unit-tested (`src/lib/__tests__/e2e-na-verdict.t1856.test.ts`).
//
// Three outcomes a step can have besides PASS / FAIL, and they are NOT the same thing:
//   SKIP - it could run here but did not (a flag, a missing binary, a running instance). Absent
//          evidence: never a pass, and `--strict` fails on it.
//   N/A  - it cannot run on this OS BY DESIGN (the POSIX-only `script` PTY recorder on Windows,
//          CDP on macOS). No evidence is possible here, so it neither passes nor blocks: every
//          step that CAN run on this OS decides the verdict. On the OS where the step can run it
//          is a real step again (a SKIP or a FAIL when it does not run).
// Before this split every Windows acceptance was red: the probe's one POSIX-only step printed
// SKIP, and accept read "a SKIP is not a PASS" as a failed step (7 of 12 reds on s850).

/** The one wording of a by-design impossibility, printed wherever one is reported. */
export function naLabel(reason) {
  return `N/A (this OS: ${reason})`;
}

/**
 * The resume-composer probe's live capture boots `claude` under `script`, a POSIX PTY recorder.
 * Windows has none (a capture there would need the launcher's own ConPTY, T1786 park): N/A there,
 * a real step (PASS / SKIP / FAIL) everywhere else.
 */
export function recorderNa(platform) {
  return platform === "win32"
    ? "win32: no PTY recorder, `script` is POSIX; the fixture shape gates still ran"
    : null;
}

const row = (out, kind) => new RegExp(`^\\s*${kind}\\b`, "m").test(out);

/**
 * A probe's run -> one accept step. The probe's own verdict rows decide, not the exit code alone
 * (the e2e README's pgrep scar); N/A rows are listed in the detail and do not count as skips.
 */
export function probeStepVerdict({ status, out = "", timedOut = false }) {
  const na = [...out.matchAll(/^\s*N\/A\s+(.+)$/gm)].map((m) => m[1].trim());
  const counted = /(\d+)\s+skipped/i.exec(out);
  const passed = row(out, "PASS") && !row(out, "FAIL");
  const skipped = row(out, "SKIP") || (counted ? Number(counted[1]) > 0 : false);
  const ok = status === 0 && passed && !skipped && !timedOut;
  let detail = `exit=${status}`;
  if (skipped) detail += " · a SKIP is not a PASS";
  else if (!passed) detail += " · no PASS line printed";
  if (na.length) detail += ` · ${na.length} step(s) N/A on this OS: ${na.join("; ")}`;
  return { ok, detail, na };
}

/** accept's last line and exit code. Steps: `ok` true | false | null (SKIP) | "na". */
export function acceptOutcome(steps) {
  const failed = steps.some((s) => s.ok === false);
  const skipped = steps.filter((s) => s.ok === null).length;
  const na = steps.filter((s) => s.ok === "na").length;
  const naNote = na ? `, ${na} N/A on this OS (cannot run here by design)` : "";
  if (failed) return { exitCode: 1, line: "✖ accept: at least one step failed — do NOT merge on this." };
  if (skipped)
    return {
      exitCode: 0,
      line: `✓ accept: every step that RAN passed — ${skipped} skipped, and a SKIP is not a pass${naNote}.`,
    };
  return {
    exitCode: 0,
    line: na
      ? `✓ accept: every step that can run on this OS ran and passed${naNote}.`
      : "✓ accept: every step ran and passed.",
  };
}

/** The label accept prints for a step. */
export function stepLabel(ok) {
  return ok === "na" ? "N/A " : ok === null ? "SKIP" : ok ? "PASS" : "FAIL";
}

/**
 * run-all's result line and exit code. Statuses: PASS / FAIL / INCONCLUSIVE / INFO / SKIP / N/A.
 * `--strict` fails on a SKIP, never on an N/A: a release gate cannot demand what this OS cannot do.
 */
export function runAllOutcome(results, { strict = false } = {}) {
  const names = (rs) => rs.map((r) => r.name).join(", ");
  const bad = results.filter((r) => r.status === "FAIL" || r.status === "INCONCLUSIVE");
  const skipped = results.filter((r) => r.status === "SKIP");
  const na = results.filter((r) => r.status === "N/A");
  if (bad.length) return { exitCode: 1, line: `RESULT: ${bad.length} probe(s) did not pass: ${names(bad)}` };
  if (strict && skipped.length)
    return {
      exitCode: 2,
      line: `RESULT: everything that ran passed, but --strict and ${skipped.length} skipped: ${names(skipped)}`,
    };
  const ran = results.filter((r) => r.status === "PASS").length;
  const extra =
    (skipped.length ? `, ${skipped.length} skipped (reasons above)` : "") +
    (na.length ? `, ${na.length} N/A on this OS (${names(na)})` : "");
  // Nothing having run is not a failure of the code, but it must not read as success either.
  if (ran === 0)
    return {
      exitCode: 3,
      line: `RESULT: nothing ran on this machine${extra}. Not a pass — there is simply no evidence.`,
    };
  return { exitCode: 0, line: `RESULT: ${ran} probe(s) passed${extra}.` };
}
