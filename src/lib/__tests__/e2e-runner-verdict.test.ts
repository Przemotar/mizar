// T1714 (s829) — the e2e runner's own verdict logic, tested.
//
// The runner decides whether a probe passed. If IT is wrong, every probe underneath it is
// decorative — and this repo already has the scar: a smoke that read `pgrep`'s own
// argument-parsing failure as "the process is gone" and printed PASS. So the rule that an exit
// code alone is not a verdict is itself a gate, not a comment.

import { describe, it, expect } from "vitest";
import { classifyProbeResult, resumeComposerSkip } from "../../../e2e/run-all.mjs";

describe("classifyProbeResult", () => {
  it("exit 0 WITH a printed verdict is a pass", () => {
    expect(classifyProbeResult({ exitCode: 0, output: "[scroll-probe] PASS: rendered position stable" }).status).toBe("PASS");
    expect(classifyProbeResult({ exitCode: 0, output: "ALL EXECUTED ASSERTIONS PASS" }).status).toBe("PASS");
  });

  it("exit 0 with NO verdict line is INCONCLUSIVE, never a pass", () => {
    // A probe that died before printing anything, or whose output vanished, must not bank a green.
    const r = classifyProbeResult({ exitCode: 0, output: "" });
    expect(r.status).toBe("INCONCLUSIVE");
    expect(r.detail).toContain("no verdict line");
    expect(classifyProbeResult({ exitCode: 0, output: "[probe] starting up…\n" }).status).toBe("INCONCLUSIVE");
  });

  it("a non-zero exit with a verdict is a fail, and names the code", () => {
    const r = classifyProbeResult({ exitCode: 1, output: "FAIL: rendered content drifted 42px" });
    expect(r.status).toBe("FAIL");
    expect(r.detail).toContain("exit 1");
  });

  it("a timeout is a fail regardless of what was printed", () => {
    expect(classifyProbeResult({ exitCode: 0, output: "PASS", timedOut: true }).status).toBe("FAIL");
  });

  it("an evidence collector is INFO, not a pass — its exit code means nothing by design", () => {
    // close-guard-probe always exits 0. Counting that as a pass would inflate the summary with a
    // probe that cannot fail.
    const r = classifyProbeResult({ exitCode: 0, output: "…console lines…", gate: false });
    expect(r.status).toBe("INFO");
    expect(r.detail).toContain("evidence only");
  });
});

// T1822 B2 row 5 (s849): run-all skipped resume-composer on Windows ("needs a PTY via `script`")
// while accept.mjs ran the same probe there and its fixture gates passed.
describe("resumeComposerSkip", () => {
  it("plans the probe on Windows - its fixture gates need no PTY recorder", () => {
    expect(resumeComposerSkip("win32", () => false)).toBeNull();
  });

  it("elsewhere it still needs `claude` on PATH", () => {
    expect(resumeComposerSkip("darwin", () => true)).toBeNull();
    expect(resumeComposerSkip("linux", () => false)).toMatch(/not on PATH/);
  });
});
