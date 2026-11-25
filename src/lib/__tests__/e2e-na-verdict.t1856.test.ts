// T1856 row 6 (s850): a step that cannot run on this OS by design is N/A, not SKIP=FAIL.
// Windows acceptance was red on every run because the resume-composer probe's POSIX-only
// `script` capture printed SKIP and accept read any SKIP as a failed step.

import { describe, it, expect } from "vitest";
import { naLabel, probeStepVerdict, acceptOutcome, runAllOutcome, stepLabel, recorderNa } from "../../../e2e/verdict.mjs";

const winProbeOut = [
  "  PASS  s836 point O fixtures exist",
  `  N/A   live \`claude\` boot screen — ${naLabel("win32: no PTY recorder, `script` is POSIX")}`,
  `  N/A   live \`claude --resume\` draws a composer row the gate can see — ${naLabel("win32: no PTY recorder, `script` is POSIX")}`,
  "  PASS  composer accepted the text",
  "",
  "PASS — 0 skipped, 2 N/A on this OS, 0 failed",
].join("\n");

describe("probeStepVerdict", () => {
  it("N/A rows do not fail the step, and are named in its detail", () => {
    const v = probeStepVerdict({ status: 0, out: winProbeOut });
    expect(v.ok).toBe(true);
    expect(v.na).toHaveLength(2);
    expect(v.detail).toContain("N/A (this OS: win32: no PTY recorder");
  });

  it("a real SKIP still fails the step (a SKIP is not a PASS)", () => {
    const out = "  PASS  fixtures\n  SKIP  live boot — `claude` is not on PATH\n\nPASS — 1 skipped, 0 failed";
    const v = probeStepVerdict({ status: 0, out });
    expect(v.ok).toBe(false);
    expect(v.detail).toContain("a SKIP is not a PASS");
  });

  it("no PASS line, a FAIL row, a non-zero exit or a timeout is never ok", () => {
    expect(probeStepVerdict({ status: 0, out: "" }).ok).toBe(false);
    expect(probeStepVerdict({ status: 0, out: "  FAIL  x\nPASS" }).ok).toBe(false);
    expect(probeStepVerdict({ status: 1, out: winProbeOut }).ok).toBe(false);
    expect(probeStepVerdict({ status: 0, out: winProbeOut, timedOut: true }).ok).toBe(false);
  });
});

describe("acceptOutcome", () => {
  it("exits 0 when every step that can run on this OS passed, and says N/A", () => {
    const r = acceptOutcome([{ ok: true }, { ok: "na" }, { ok: true }]);
    expect(r.exitCode).toBe(0);
    expect(r.line).toContain("every step that can run on this OS ran and passed");
    expect(r.line).toContain("1 N/A on this OS");
  });

  it("a failed step is still exit 1, N/A or not", () => {
    expect(acceptOutcome([{ ok: "na" }, { ok: false }]).exitCode).toBe(1);
  });

  it("a SKIP is still said as a SKIP", () => {
    const r = acceptOutcome([{ ok: true }, { ok: null }]);
    expect(r.exitCode).toBe(0);
    expect(r.line).toContain("1 skipped, and a SKIP is not a pass");
  });

  it("labels", () => {
    expect([stepLabel(true), stepLabel(false), stepLabel(null), stepLabel("na")]).toEqual(["PASS", "FAIL", "SKIP", "N/A "]);
  });
});

describe("runAllOutcome", () => {
  it("--strict fails on a SKIP but never on an N/A", () => {
    const naOnly = [
      { name: "smoke", status: "PASS" },
      { name: "smoke-mac", status: "N/A" },
    ];
    expect(runAllOutcome(naOnly, { strict: true }).exitCode).toBe(0);
    expect(runAllOutcome(naOnly, { strict: true }).line).toContain("1 N/A on this OS (smoke-mac)");
    expect(runAllOutcome([...naOnly, { name: "scroll", status: "SKIP" }], { strict: true }).exitCode).toBe(2);
  });

  it("nothing ran (only N/A) is no evidence, exit 3; a FAIL is exit 1", () => {
    expect(runAllOutcome([{ name: "a", status: "N/A" }]).exitCode).toBe(3);
    expect(runAllOutcome([{ name: "a", status: "FAIL" }, { name: "b", status: "N/A" }]).exitCode).toBe(1);
  });
});

describe("recorderNa (the POSIX recorder step)", () => {
  it("is N/A on Windows and a real step on macOS / Linux", () => {
    expect(recorderNa("win32")).toMatch(/script.*POSIX/);
    expect(recorderNa("darwin")).toBeNull();
    expect(recorderNa("linux")).toBeNull();
  });
});
