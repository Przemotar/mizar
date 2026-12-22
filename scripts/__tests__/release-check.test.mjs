// B222: the release suite's one command reads each step's log for what it covered and for a
// failure a passing exit code hides.
import { describe, expect, it } from "vitest";
import { STEPS, summarize, fmtTime, plan, wantFull, quickSteps, FULL_EVERY_DAYS, vitestGreenOn } from "../release-check.mjs";

describe("release-check quick and full (owner 2026-10-21)", () => {
  const day = 86_400_000;
  it("runs full on --full, on a week-old or missing full run; quick otherwise and on --quick", () => {
    const now = 100 * day;
    expect(wantFull(["node", "x", "--full"], now - day, now)).toBe(true);
    expect(wantFull(["node", "x"], 0, now)).toBe(true);
    expect(wantFull(["node", "x"], now - (FULL_EVERY_DAYS + 1) * day, now)).toBe(true);
    expect(wantFull(["node", "x"], now - day, now)).toBe(false);
    expect(wantFull(["node", "x", "--quick"], 0, now)).toBe(false);
  });
  it("the quick suite: no Rust step without a Rust change, the gate for the changed areas + smoke, dark only", () => {
    expect(quickSteps({ rustChanged: false, ref: "v0.1.67" }).map((s) => s.id)).toEqual(["verify", "knip", "build", "gate", "sends", "perf"]);
    expect(quickSteps({ rustChanged: true, ref: "v0.1.67" }).map((s) => s.id)).toEqual(["verify", "knip", "cargo", "build", "gate", "sends", "perf"]);
    const gate = quickSteps({ rustChanged: false, ref: "v0.1.67" }).find((s) => s.id === "gate");
    expect(gate.args).toEqual(["gate", "--jobs", "3", "--changed", "v0.1.67", "--smoke", "--dark-only"]);
    const verify = quickSteps({ rustChanged: true, ref: "v0.1.67" })[0].args.join(" ");
    expect(verify).not.toMatch(/clippy|fmt:check/);
    // B277: the quick verify keeps every check the full one has, except the Rust ones it moves to cargo
    expect(verify).toMatch(/test:types/);
    expect(quickSteps({ rustChanged: true, ref: "v0.1.67" })[2].args.join(" ")).toMatch(/clippy.*cargo test --all-targets/);
  });
  it("plan picks the quick steps unless full, and --from works on them", () => {
    expect(plan(["node", "x"], { full: false, rustChanged: false, ref: "v1" }).map((s) => s.id)).toEqual(["verify", "knip", "build", "gate", "sends", "perf"]);
    expect(plan(["node", "x", "--from", "gate"], { full: false, rustChanged: false, ref: "v1" }).map((s) => s.id)).toEqual(["gate", "sends", "perf"]);
    expect(plan(["node", "x"], { full: true, rustChanged: false, ref: "v1" }).map((s) => s.id)).toEqual(["verify", "knip", "cargo", "build", "gate", "sends", "perf"]);
  });
});

describe("release-check (B222)", () => {
  it("runs the steps in the release order, perf (B233) last", () => {
    expect(STEPS.map((s) => s.id)).toEqual(["verify", "knip", "cargo", "build", "gate", "sends", "perf"]);
  });
  it("--no-perf skips the perf step, --from resumes", () => {
    expect(plan(["node", "x"]).map((s) => s.id)).toEqual(["verify", "knip", "cargo", "build", "gate", "sends", "perf"]);
    expect(plan(["node", "x", "--no-perf"]).map((s) => s.id)).toEqual(["verify", "knip", "cargo", "build", "gate", "sends"]);
    expect(plan(["node", "x", "--from", "gate"]).map((s) => s.id)).toEqual(["gate", "sends", "perf"]);
    expect(plan(["node", "x", "--from", "gate", "--no-perf"]).map((s) => s.id)).toEqual(["gate", "sends"]);
    expect(plan(["node", "x", "--only", "gate"]).map((s) => s.id)).toEqual(["gate"]); // CI: no sends, no perf there
  });
  it("reads the perf step's verdict (B233)", () => {
    expect(summarize("perf", "  table\nperf-check: pass, 6 figure(s) within budget (baseline from 2026-10-18, +30 % and at least +20 ms)\n")).toEqual({ note: "6 figures within budget", bad: null });
    expect(summarize("perf", "perf-check: workingTaskMsPerSec past budget - measuring again once\nperf-check: FAILED, 1 figure(s) over budget (twice): workingTaskMsPerSec - baseline from 2026-10-18; log: x\n")).toEqual({ note: "1 figure(s) over budget", bad: "1 figure(s) over budget" });
    expect(summarize("perf", "perf-check: FAILED - the gate run exited 1; log: x").bad).toBe("perf-check failed");
    expect(summarize("perf", "perf-check: pass, baseline recorded (none for this machine yet) from the median of 3 run(s) for \"m\"").note).toMatch(/baseline recorded/);
    expect(summarize("perf", "crashed").bad).toMatch(/no verdict/);
  });
  it("counts the tests and catches a failed one", () => {
    expect(summarize("verify", " Test Files  300 passed (300)\n      Tests  3955 passed (3955)\n")).toEqual({ note: "3955 tests", bad: null });
    expect(summarize("verify", "      Tests  1 failed | 3954 passed (3955)\n").bad).toBe("a test failed");
    expect(summarize("knip", "")).toEqual({ note: "no dead code", bad: null });
    expect(summarize("knip", "Unused exports (3)\nfoo  src/a.ts:1:1\nUnused exported types (2)\n")).toEqual({ note: "5 dead-code finding(s)", bad: "5 knip finding(s)" });
  });
  it("sums the Rust test results", () => {
    const log = "test result: ok. 911 passed; 0 failed\ntest result: ok. 12 passed; 0 failed\n";
    expect(summarize("cargo", log)).toEqual({ note: "923 Rust tests", bad: null });
    expect(summarize("cargo", "test result: FAILED. 1 passed; 1 failed").bad).toMatch(/failed/);
  });
  it("refuses a build whose log hides a TypeScript error behind exit 0", () => {
    expect(summarize("build", "vite v7\n✓ built in 13.2s").bad).toBeNull();
    expect(summarize("build", "src/x.ts(1,1): error TS2322: nope\n✓ built in 13.2s").bad).toMatch(/TypeScript/);
    expect(summarize("build", "transforming...").bad).toMatch(/built in/);
  });
  it("counts the gate's states and its failures", () => {
    const log = "✓ 01-a    x\n✓ 02-b    y\n✗ 03-c Error: z\n✗ RENDER-AUDIT FAILED — 1 broken state(s): 03-c\n";
    expect(summarize("gate", log)).toEqual({ note: "3 states", bad: "1 state(s) failed" });
    expect(summarize("gate", "✓ 01-a\n✓ 02-b\n\n✓ render-audit: every UX state rendered").bad).toBeNull();
  });
  it("prints minutes and seconds", () => {
    expect(fmtTime(42_000)).toBe("42 s");
    expect(fmtTime(305_000)).toBe("5 min 05 s");
  });
});

describe("B277 preflight and the flaky re-run", () => {
  it("names what stops the suite from starting", async () => {
    const { preflightProblems } = await import("../release-check.mjs");
    expect(preflightProblems({ freeMemGb: 8, freeDiskGb: 100, heavy: [] })).toEqual([]);
    expect(preflightProblems({ freeMemGb: 1, freeDiskGb: 100, heavy: [] })[0]).toMatch(/memory/);
    expect(preflightProblems({ freeMemGb: 8, freeDiskGb: 10, heavy: [] })[0]).toMatch(/clean:target/);
    expect(preflightProblems({ freeMemGb: 8, freeDiskGb: 100, heavy: ["cargo"] })[0]).toMatch(/cargo/);
  });
  it("B308: on macOS counts the reclaimable pages, not the free ones alone", async () => {
    const { vmStatAvailableBytes } = await import("../release-check.mjs");
    const vm = [
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free:                                    38959.",
      "Pages active:                                 726982.",
      "Pages inactive:                               695569.",
      "Pages speculative:                             30032.",
      "Pages wired down:                             235890.",
      "Pages purgeable:                               30237.",
    ].join("\n");
    expect(vmStatAvailableBytes(vm)).toBe((38959 + 695569 + 30032 + 30237) * 16384);
    expect(vmStatAvailableBytes("no header")).toBeNull();
  });
  it("finds a heavy process in a Windows or a Unix listing, not a lookalike", async () => {
    const { heavyIn } = await import("../release-check.mjs");
    expect(heavyIn('"cargo.exe","1234","Console"\n"node.exe","5"', "cargo")).toBe(true);
    expect(heavyIn("/usr/bin/rustc\n/bin/zsh", "rustc")).toBe(true);
    expect(heavyIn('"cargo-audit.exe","1"', "cargo")).toBe(false);
    expect(heavyIn('"node.exe","5"', "chrome-headless-shell")).toBe(false);
  });
  it("reads the failed state names out of a gate log", async () => {
    const { failedStates } = await import("../release-check.mjs");
    expect(failedStates("✓ a\n✗ 238-clone-at-bottom-dark Error: x\n✗ 12-x~dark Error: y\n✗ RENDER-AUDIT FAILED — 2 broken")).toEqual(["238-clone-at-bottom-dark", "12-x"]);
  });
});

// B490 (owner 2026-11-08, pick 7): a whole `pnpm test` green on this clean commit is not run again.
describe("B490: vitest already green on the commit", () => {
  it("the stamp counts only for the same commit on a clean tree", () => {
    const stamp = JSON.stringify({ head: "abc", at: 1 });
    expect(vitestGreenOn(stamp, "abc", false)).toBe(true);
    expect(vitestGreenOn(stamp, "def", false)).toBe(false);
    expect(vitestGreenOn(stamp, "abc", true)).toBe(false);
    expect(vitestGreenOn("", "abc", false)).toBe(false);
    expect(vitestGreenOn("not json", "abc", false)).toBe(false);
  });
  it("the quick verify leaves vitest out only then; the other checks stay", () => {
    const withIt = quickSteps({ rustChanged: false, ref: "v0.1.0" })[0].args.join(" ");
    const without = quickSteps({ rustChanged: false, ref: "v0.1.0", vitestGreen: true })[0].args.join(" ");
    expect(withIt).toContain("vitest --run");
    expect(without).not.toContain("vitest");
    for (const check of ["lint", "tsc -b", "test:types", "identity:check", "version:check"]) expect(without).toContain(check);
  });
});
