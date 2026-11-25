// T1786 (s847) — the rule that makes a Windows acceptance run safe to start while the owner is
// working: an e2e script may stop only the process it started.
//
// THE INCIDENT THIS PINS: `smoke.mjs` opened with `taskkill /IM claude-launcher.exe /F`. On
// 2026-09-20 the owner's own launcher was pid 25604, so the only Windows driver in the repo would
// have killed his session to run a test — and the acceptant refused to run it at all, which is why
// every Windows batch since carries no e2e line.

import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AUDIT_BIN,
  AUDIT_IDENTIFIER,
  MAIN_IMAGE,
  auditBinaryPath,
  auditBuildCommand,
  auditConfigDir,
  auditStateDir,
  scratchRoot,
  auditTmuxSocket,
  AUDIT_SUFFIX,
  instanceSuffix,
  SHIPPED_IDENTIFIER,
  BACKGROUND_WINDOW_ENV,
  backgroundWindowEnv,
  backgroundWindowHide,
  mainLauncherPids,
  ownerLauncherExe,
  ownerLauncherPids,
  parseProcessCsv,
  parseTasklistPids,
  stopByPid,
} from "./audit-instance.mjs";

const TASKLIST_TWO = [
  '"claude-launcher.exe","25604","Console","1","97 280 K"',
  '"claude-launcher.exe","31002","Console","1","12 000 K"',
].join("\r\n");

describe("T1786 — the audit instance is a separate identity", () => {
  it("never shares the main launcher's identifier, binary name or config dir", () => {
    expect(AUDIT_IDENTIFIER).toBe("com.ptarkowski.mizar-audit");
    expect(AUDIT_IDENTIFIER).not.toBe("com.ptarkowski.mizar");
    expect(AUDIT_BIN).toBe("claude-launcher-audit");
    expect(`${AUDIT_BIN}.exe`).not.toBe(MAIN_IMAGE);
    expect(auditConfigDir()).toContain(AUDIT_IDENTIFIER);
    // The owner's own config dir ends in the MAIN identifier; this one cannot.
    expect(auditConfigDir().endsWith("com.ptarkowski.mizar")).toBe(false);
  });

  it("B340: its home-folder state is its own folder, never the main copy's ~/.claude-launcher", () => {
    // src-tauri/src/app_identity.rs: the `-audit` identity gets `.claude-launcher-audit`.
    expect(auditStateDir("/mock/home")).toBe(join("/mock/home", ".claude-launcher-audit"));
    expect(auditStateDir("/mock/home")).not.toBe(join("/mock/home", ".claude-launcher"));
  });

  it("B359: the probes' throwaway project folders live under the audit state, never the main folder", () => {
    expect(scratchRoot("/mock/home")).toBe(join("/mock/home", ".claude-launcher-audit", "scratch"));
    // every probe that made one takes its root from here (it used ~/.claude-launcher before)
    const here = dirname(fileURLToPath(import.meta.url));
    for (const f of ["accept.mjs", "qa-run.mjs", "scroll-frames-probe.mjs", "survival-probe.mjs", "live-check-probe.mjs"]) {
      const src = readFileSync(join(here, f), "utf8");
      expect(src.includes("scratchRoot()"), f).toBe(true);
      expect(src.includes('join(homedir(), ".claude-launcher"'), f).toBe(false);
    }
  });

  it("B340: its tmux socket is its own, never the owner's claude-launcher", () => {
    expect(auditTmuxSocket()).toBe("claude-launcher-audit");
    expect(auditTmuxSocket()).not.toBe("claude-launcher");
    expect(instanceSuffix(SHIPPED_IDENTIFIER)).toBe("");
    expect(instanceSuffix("com.example.x/y")).toBe("-com.example.x_y");
  });

  it("B340: the mirror's identifiers are the Rust rule's (tauri.conf.json, identifier_migration.rs)", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const conf = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
    expect(conf.identifier).toBe(SHIPPED_IDENTIFIER);
    const migration = readFileSync(join(root, "src-tauri", "src", "identifier_migration.rs"), "utf8");
    expect(migration).toContain(`const NEW_IDENTIFIER: &str = "${SHIPPED_IDENTIFIER}";`);
    expect(migration).toContain(`const AUDIT_SUFFIX: &str = "${AUDIT_SUFFIX}";`);
    const build = JSON.parse(readFileSync(join(root, "e2e", "audit-build.json"), "utf8"));
    expect(build.identifier).toBe(AUDIT_IDENTIFIER);
    expect(AUDIT_IDENTIFIER).toBe(`${SHIPPED_IDENTIFIER}${AUDIT_SUFFIX}`);
  });

  it("the binary it looks for is the audit one, and the build override is a file both platforms read", () => {
    // Windows looks for the renamed exe; macOS for the audit product's .app bundle (CI runs macOS).
    const bin = auditBinaryPath("/repo/launcher");
    if (process.platform === "win32") expect(bin).toContain("claude-launcher-audit.exe");
    else expect(bin).toContain("Audit.app/Contents/MacOS/");
    const build = auditBuildCommand();
    expect(build.args).toContain("e2e/audit-build.json");
    expect(build.args.join(" ")).toContain("tauri build");
    // macOS: the .app only - the DMG step drives Finder and stalls on an Automation prompt
    if (process.platform === "darwin") expect(build.args.join(" ")).toContain("--bundles app");
  });
});

describe("T1786 — an e2e script stops only what it started", () => {
  it("THE CASE: a protected pid is refused, and nothing is sent to it", () => {
    const runner = vi.fn(() => ({ status: 0 }));
    const verdict = stopByPid(25604, { guardPids: [25604], runner });
    expect(verdict.stopped).toBe(false);
    expect(verdict.reason).toMatch(/refused/);
    expect(runner).not.toHaveBeenCalled();
  });

  it("no pid at all is a no-op, never a by-name kill", () => {
    const runner = vi.fn(() => ({ status: 0 }));
    expect(stopByPid(undefined, { runner }).stopped).toBe(false);
    expect(runner).not.toHaveBeenCalled();
  });

  it("the pid it DID start is stopped by pid, with its tree", () => {
    const runner = vi.fn(() => ({ status: 0 }));
    const kill = vi.fn();
    const verdict = stopByPid(31002, { guardPids: [25604], runner, kill });
    expect(verdict.stopped).toBe(true);
    if (process.platform !== "win32") expect(kill).toHaveBeenCalledWith(31002, "SIGTERM");
    if (process.platform === "win32") {
      expect(runner).toHaveBeenCalledWith(
        "taskkill",
        ["/PID", "31002", "/T", "/F"],
        expect.anything(),
      );
      // The image-name form — the one that killed the owner's launcher — is never spelled.
      const args = runner.mock.calls.flat(2).join(" ");
      expect(args).not.toContain("/IM");
      expect(args).not.toContain(MAIN_IMAGE);
    }
  });

  it("a live main launcher is DETECTED so a driver can skip instead of killing", () => {
    const runner = vi.fn(() => ({ stdout: TASKLIST_TWO }));
    const pids = mainLauncherPids(runner);
    if (process.platform === "win32") {
      expect(pids).toEqual([25604, 31002]);
      expect(runner).toHaveBeenCalledWith(
        "tasklist",
        ["/FI", `IMAGENAME eq ${MAIN_IMAGE}`, "/FO", "CSV", "/NH"],
        expect.anything(),
      );
    } else {
      expect(pids).toEqual([]);
    }
  });

  it("`INFO: No tasks are running` is zero pids, not a parse error", () => {
    expect(parseTasklistPids("INFO: No tasks are running which match the specified criteria.")).toEqual([]);
    expect(parseTasklistPids("")).toEqual([]);
    expect(parseTasklistPids(TASKLIST_TWO)).toEqual([25604, 31002]);
  });
});

// T1849 item 4 (s850 17:57): the survival step watched EVERY `claude-launcher.exe` as the owner's.
// A parallel stranger-test instance (a fresh-clone build, pid 46284) closed mid-run and turned the
// step red while the owner's launcher (pid 17976) was alive. Same image name, different exe path:
// the owner's launcher is the one running from HIS exe.
describe("T1849 — the owner's launcher is identified by its exe path, not its image name", () => {
  const OWNER_EXE = "C:\\work\\repo\\tools\\claude-launcher\\src-tauri\\target\\release\\claude-launcher.exe";
  const CSV = [
    '"ProcessId","ExecutablePath"',
    `"17976","${OWNER_EXE}"`,
    '"46284","C:\\Users\\x\\AppData\\Local\\Temp\\stranger\\claude-launcher\\src-tauri\\target\\release\\claude-launcher.exe"',
  ].join("\r\n");

  it("reads pid + exe path per process from the CIM answer", () => {
    expect(parseProcessCsv(CSV)).toEqual([
      { pid: 17976, exe: OWNER_EXE },
      { pid: 46284, exe: expect.stringContaining("stranger") },
    ]);
    expect(parseProcessCsv("")).toEqual([]);
  });

  it("only the process running from the owner's exe is the owner's (case and slash insensitive)", () => {
    const procs = parseProcessCsv(CSV);
    expect(ownerLauncherPids(procs, OWNER_EXE)).toEqual([17976]);
    expect(ownerLauncherPids(procs, OWNER_EXE.toLowerCase().replace(/\\/g, "/"))).toEqual([17976]);
  });

  it("a process whose exe cannot be read is kept as possibly his (unknown is not 'not his')", () => {
    const procs = [...parseProcessCsv(CSV), { pid: 5000, exe: null }];
    expect(ownerLauncherPids(procs, OWNER_EXE)).toEqual([17976, 5000]);
  });

  it("no known owner exe = every launcher is watched (the old, conservative answer)", () => {
    expect(ownerLauncherPids(parseProcessCsv(CSV), null)).toEqual([17976, 46284]);
  });

  it("the owner's exe is the release build in the repo's MAIN checkout, from a worktree too", () => {
    const runner = vi.fn((cmd, args) => {
      if (args.includes("--show-toplevel")) return { status: 0, stdout: "C:/wt/agent-1\n" };
      if (args.includes("--git-common-dir")) return { status: 0, stdout: "C:/work/repo/.git\n" };
      return { status: 1, stdout: "" };
    });
    const exe = ownerLauncherExe("C:/wt/agent-1/tools/claude-launcher", { runner, env: {} });
    expect(exe?.replace(/\\/g, "/")).toBe(
      "C:/work/repo/tools/claude-launcher/src-tauri/target/release/claude-launcher.exe",
    );
    expect(ownerLauncherExe("C:/x", { runner, env: { CLAUDE_LAUNCHER_OWNER_EXE: "D:/mine.exe" } })).toBe("D:/mine.exe");
  });
});

describe("T1900 — the audit window starts in the background unless --show", () => {
  it("sets the switch by default", () => {
    expect(BACKGROUND_WINDOW_ENV).toBe("CLAUDE_LAUNCHER_BACKGROUND_WINDOW");
    expect(backgroundWindowEnv(["node", "e2e/live-check-probe.mjs", "--no-build"])).toEqual({
      CLAUDE_LAUNCHER_BACKGROUND_WINDOW: "1",
    });
  });
  it("--show clears it, overriding an inherited value", () => {
    const inherited = { CLAUDE_LAUNCHER_BACKGROUND_WINDOW: "1" };
    const env = { ...inherited, ...backgroundWindowEnv(["node", "p.mjs", "--show"]) };
    expect(env.CLAUDE_LAUNCHER_BACKGROUND_WINDOW).toBe("");
  });
  it("hides the startup console (windowsHide) unless --show", () => {
    expect(backgroundWindowHide(["node", "p.mjs"])).toBe(true);
    expect(backgroundWindowHide(["node", "p.mjs", "--show"])).toBe(false);
  });
});
