#!/usr/bin/env node
// T1714 (s847) — THE RUNNER'S OWN CANARY.
//
// The acceptance line this exists for: "`pnpm e2e` exits 0 on a healthy build and non-zero WITH A
// NAMED FAILING PROBE otherwise". The first half is provable any day a probe runs. The second half
// was not provable at all without breaking a real probe on purpose — and a suite whose failure
// path has never been executed is a suite nobody has tested.
//
// So the failure is a first-class, controlled input instead: this probe prints a verdict and exits
// by a flag, and the runner includes it only when asked (`pnpm e2e --selftest` / `--selftest-fail`).
// It touches nothing — no binary, no window, no session, no quota — so it is runnable on every
// platform, which is also what makes the runner's reporting testable on a machine where the real
// CDP probes cannot run at all.
//
//   node e2e/selftest-probe.mjs            -> prints PASS, exit 0
//   node e2e/selftest-probe.mjs --fail     -> prints FAIL, exit 1
//   node e2e/selftest-probe.mjs --silent   -> prints no verdict, exit 0 (the INCONCLUSIVE case)

const argv = process.argv.slice(2);

if (argv.includes("--silent")) {
  // Honesty rule 2: an exit code is a claim, the printed verdict is the evidence. This is the
  // shape the rule exists for — a probe that says nothing and exits 0.
  console.log("selftest: exiting 0 without printing a verdict (the INCONCLUSIVE case)");
  process.exit(0);
}

if (argv.includes("--fail")) {
  console.log("selftest: the runner's failure path, on purpose");
  console.log("FAIL — selftest-probe was asked to fail (--fail)");
  process.exit(1);
}

console.log("selftest: the runner's success path");
console.log("PASS — selftest-probe ran and asserted nothing, which is all it claims");
process.exit(0);
