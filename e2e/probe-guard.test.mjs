// T1786 attempt 2 (acceptant, s847) — the rule, now that four scripts share it.
//
// `close-guard-probe`, `lifecycle-probe` and `scroll-probe` each carried their own
// `taskkill /IM claude-launcher.exe /F`. They import `probe-guard.mjs` now, and what this file
// pins is the module's two promises: it stops ONLY a pid it was told about, and it aims even a
// WM_CLOSE at that pid rather than at every process called claude-launcher.

import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { rememberStartedPid, startedPidOrNull, stopStarted } from "./probe-guard.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(join(HERE, f), "utf8");
const PROBES = ["close-guard-probe.mjs", "lifecycle-probe.mjs", "scroll-probe.mjs", "smoke.mjs"];

beforeEach(() => rememberStartedPid(null));

describe("T1786 — no probe kills by image name any more", () => {
  it("THE CASE: no probe EXECUTES a kill by image name", () => {
    for (const f of PROBES) {
      // A comment may name the line that was removed (that is how the scar stays readable); an
      // execSync of it may not exist.
      const executed = read(f)
        .split(String.fromCharCode(10))
        .filter((l) => l.includes("taskkill /IM") && !l.trim().startsWith("//"));
      expect(executed, `${f} still kills by image name`).toEqual([]);
    }
  });

  it("every probe that spawns a launcher refuses when one it did not start is live", () => {
    for (const f of ["close-guard-probe.mjs", "lifecycle-probe.mjs", "scroll-probe.mjs"]) {
      expect(read(f), `${f} does not refuse`).toContain("refuseIfLauncherLive(");
      expect(read(f), `${f} does not remember its pid`).toContain("rememberStartedPid(child.pid)");
    }
  });

  it("a WM_CLOSE is aimed at the started pid, never at every claude-launcher", () => {
    for (const f of ["close-guard-probe.mjs", "lifecycle-probe.mjs"]) {
      const src = read(f);
      expect(src).toContain("Get-Process -Id ");
      expect(src).not.toContain("Get-Process claude-launcher");
    }
  });

  it("stopStarted is a no-op until a pid is remembered", () => {
    expect(startedPidOrNull()).toBeNull();
    // No pid: nothing is stopped and nothing throws.
    expect(() => stopStarted()).not.toThrow();
    rememberStartedPid(4242);
    expect(startedPidOrNull()).toBe(4242);
  });
});

describe("T1786 — the audit build cannot touch the running launcher's binary", () => {
  it("THE FIX BY CONSTRUCTION: its target dir is its own, and the exe is under it", async () => {
    const { auditBinaryPath, auditBuildCommand, AUDIT_TARGET_SUBDIR } = await import(
      "./audit-instance.mjs"
    );
    expect(AUDIT_TARGET_SUBDIR).toContain("audit");
    expect(auditBuildCommand().env.CARGO_TARGET_DIR).toBe(AUDIT_TARGET_SUBDIR);
    const binary = auditBinaryPath("/repo/launcher");
    expect(binary).toContain(AUDIT_TARGET_SUBDIR);
    // The path the owner's launcher runs from, and which Windows will not let anyone replace.
    expect(binary).not.toContain(join("target", "release", "claude-launcher.exe"));
  });
});
