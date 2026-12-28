// B277: `pnpm build:exe` counts a build only when all three checks hold, and names the copies it
// renames aside the way `pnpm clean:target` recognises them.
import { describe, it, expect } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asideName, putBack, verdict } from "../build-exe.mjs";

describe("asideName", () => {
  it("puts the stamp before the extension, and after a name without one", () => {
    expect(asideName("claude-launcher.exe", "20261022-120000")).toBe("claude-launcher.bak-20261022-120000.exe");
    expect(asideName("x64/OpenConsole.exe", "20261022-120000")).toBe("x64/OpenConsole.bak-20261022-120000.exe");
    expect(asideName("claude-launcher", "20261022-120000")).toBe("claude-launcher.bak-20261022-120000");
  });
});

describe("verdict", () => {
  const ok = { beforeMtime: 1, afterMtime: 2, log: "vite ... built in 10.9s\nFinished release", exeBytes: "...index.html..." };
  it("a good build passes", () => {
    expect(verdict(ok)).toEqual([]);
  });
  it("an exe that did not change is not a build", () => {
    expect(verdict({ ...ok, afterMtime: 1 })).toEqual(["the exe's mtime did not advance"]);
  });
  it("a TypeScript error hidden behind exit 0 fails it", () => {
    expect(verdict({ ...ok, log: ok.log + "\nsrc/x.ts(1,1): error TS2307: Cannot find module" })).toContain(
      "the log carries `error TS` or `ELIFECYCLE`",
    );
  });
  it("an exe without the frontend fails it", () => {
    expect(verdict({ ...ok, exeBytes: "no frontend here" })).toContain("the frontend is not inside the exe (no index.html)");
  });
});

// B362: on the Mac his copy runs from the bundle, which `--no-bundle` never refreshed.
// FAILS BEFORE: build-exe had no buildPlan / listsLocalIdentity (every platform built --no-bundle).
import { buildPlan, listsLocalIdentity, MAC_APP, LOCAL_SIGNING_IDENTITY } from "../build-exe.mjs";
import { join } from "node:path";
import { readFileSync } from "node:fs";

describe("B362 - the Mac builds and checks the app bundle", () => {
  it("Mac: --bundles app, the bundle's binary, signed with the local identity when listed", () => {
    const p = buildPlan("darwin", { identityListed: true });
    expect(p.args).toEqual(["tauri:build", "--bundles", "app", "--features", "flight-recorder"]);
    expect(p.exe).toBe(join(MAC_APP, "Contents", "MacOS", "claude-launcher"));
    expect(p.env).toEqual({ MIZAR_FLIGHT_RECORDER: "1", APPLE_SIGNING_IDENTITY: LOCAL_SIGNING_IDENTITY });
    expect(p.verifySignature).toBe(true);
  });
  it("Mac: an identity already in the environment is kept; none listed builds unsigned", () => {
    expect(buildPlan("darwin", { identityListed: true, identityInEnv: true }).env).toEqual({ MIZAR_FLIGHT_RECORDER: "1" });
    const unsigned = buildPlan("darwin", {});
    expect(unsigned.env).toEqual({ MIZAR_FLIGHT_RECORDER: "1" });
    expect(unsigned.verifySignature).toBe(false);
  });
  it("Windows and Linux keep --no-bundle and the release exe", () => {
    expect(buildPlan("win32").args).toEqual(["tauri:build", "--no-bundle", "--features", "flight-recorder"]);
    expect(buildPlan("win32").exe.endsWith("claude-launcher.exe")).toBe(true);
    expect(buildPlan("linux").args).toEqual(["tauri:build", "--no-bundle", "--features", "flight-recorder"]);
  });
  // B642 (E21): his copy carries the flight recorder on every platform - the Cargo feature and the
  // web view's define together; a public installer (release-bundle.mjs) passes neither.
  it("E21: his build:exe copy carries the flight recorder, a public installer does not", () => {
    for (const os of ["win32", "darwin", "linux"]) {
      const p = buildPlan(os, {});
      expect(p.args.slice(-2)).toEqual(["--features", "flight-recorder"]);
      expect(p.env.MIZAR_FLIGHT_RECORDER).toBe("1");
    }
    const bundle = readFileSync(join(import.meta.dirname, "..", "release-bundle.mjs"), "utf8");
    expect(bundle).not.toMatch(/flight-recorder|MIZAR_FLIGHT_RECORDER/);
  });
  it("the identity counts only when listed as valid (the in-app rebuild's rule)", () => {
    expect(listsLocalIdentity('  1) 902A88 "Coorbit Local"\n     1 valid identities found\n')).toBe(true);
    expect(listsLocalIdentity('  1) 902A88 "Coorbit Local" (CSSMERR_TP_NOT_TRUSTED)\n')).toBe(false);
    expect(listsLocalIdentity('  1) 902A88 "Coorbit Local 2"\n')).toBe(false);
    expect(listsLocalIdentity("     0 valid identities found\n")).toBe(false);
  });
});

// 2026-12-28: a build that did not compile left no exe, so a closed Mizar could not be opened again.
describe("putBack", () => {
  it("a failed build gives back what it set aside, never over a file the build did write", () => {
    const dir = mkdtempSync(join(tmpdir(), "mizar-put-back-"));
    try {
      writeFileSync(join(dir, asideName("app.exe", "s1")), "old app");
      writeFileSync(join(dir, asideName("helper.dll", "s1")), "old helper");
      writeFileSync(join(dir, "helper.dll"), "new helper");
      expect(putBack(dir, ["app.exe", "helper.dll", "never-there.exe"], "s1")).toEqual(["app.exe"]);
      expect(readFileSync(join(dir, "app.exe"), "utf8")).toBe("old app");
      expect(readFileSync(join(dir, "helper.dll"), "utf8")).toBe("new helper");
      expect(existsSync(join(dir, asideName("app.exe", "s1")))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
