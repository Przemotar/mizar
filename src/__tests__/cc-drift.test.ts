// T1645 — the DRIFT GATE for everything the launcher copies from Claude Code.
//
// ## Why the existing gate could not do this
//
// `claude-cli-help.realdrift.test.ts` pins a FROZEN `--help` string from 2.1.209 and checks that
// the parser still parses it. That proves the parser works on an old input; it cannot notice that
// the CLI moved. Nothing in this repo shelled out to a LIVE `claude` — so a value hand-copied from
// the binary had no expiry, and three of them rotted in production (the model allow-list dropped
// the owner's most-used model, `EFFORT_ALLOWED` carried an invented `auto`, the hook-event list
// knew 1 of 33).
//
// ## What this gate does, and where it runs
//
// Two halves, deliberately split by cost:
//
//   * ALWAYS — the committed manifest's SHAPE: every pinned entry non-empty and anchored, every
//     entry's policy declared with a reason, the model list still `discover`, the enums the app
//     consumes actually present. Hermetic, milliseconds, green on a fresh clone.
//   * OPT-IN (`CC_DRIFT=1`) — the live comparison against the INSTALLED binary. It reads a ~200 MB
//     single-file executable and spawns `claude --version`; measured here, doing that inside the
//     unit-test worker stalled the whole suite past 10 minutes. A gate that makes `pnpm test`
//     unusable gets deleted, so the live half lives where it belongs: one command,
//     `node scripts/cc-capabilities.mjs --check` (exit 1 + a printed diff on drift), and this test
//     runs it when asked.
//
// The repo's own lesson about shipping tests: a suite that is green on the
// author's host and red — or hung — in a fresh clone is worse than no suite. So the default path
// asserts what is committed, and says plainly that it did not talk to a binary.

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CC_CAPABILITY_NAMES,
  CC_CLI_FLAGS,
  CC_EFFORT_LEVELS,
  CC_HOOK_EVENTS,
  CC_MANIFEST_VERSION,
  capability,
} from "@/generated/cc-capabilities";

// `new URL(...).pathname` yields `/C:/repo/...` on Windows, which `resolve` then glues onto the cwd
// drive — the same defect already fixed in `cc-literals-gate.test.ts` (T1770 F18). `fileURLToPath`
// is correct on both platforms.
const LAUNCHER = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(LAUNCHER, "scripts", "cc-capabilities.mjs");
const GATE = join(LAUNCHER, "scripts", "cc-drift-gate.mjs");
const GENERATED = join(LAUNCHER, "src", "generated");

/** Run a script and return its exit code plus everything it printed. */
function run(script: string, args: string[], env: NodeJS.ProcessEnv = {}): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      timeout: 300_000,
      env: { ...process.env, ...env },
    });
    return { code: 0, out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { code: e.status ?? 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

/** Is a `claude` binary reachable? Mirrors the extractor's own search, cheaply. */
function claudeExists(): boolean {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
  const candidates = [
    process.env.CLAUDE_BIN,
    home && join(home, ".local", "bin", "claude"),
    home && join(home, ".local", "bin", "claude.exe"),
    home && join(home, "AppData", "Local", "Programs", "claude", "claude.exe"),
  ].filter(Boolean) as string[];
  if (candidates.some((c) => existsSync(c))) return true;
  for (const [cmd, arg] of [
    ["which", "claude"],
    ["where", "claude"],
  ]) {
    try {
      const out = execFileSync(cmd, [arg], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      if (out.split(/\r?\n/).some((l) => l.trim() && existsSync(l.trim()))) return true;
    } catch {
      /* not found this way */
    }
  }
  return false;
}

/** The live half only runs when it is asked for — see the header. */
const DRIFT_OPT_IN = process.env.CC_DRIFT === "1";
const HAS_CLAUDE = DRIFT_OPT_IN && claudeExists();

describe("the committed capability manifest", () => {
  it("carries a version and a non-empty value for every PINNED entry", () => {
    expect(CC_MANIFEST_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    for (const name of CC_CAPABILITY_NAMES) {
      const e = capability(name);
      expect(["discover", "pin", "hardcode"]).toContain(e.policy);
      expect(e.why.length, `${name} must say WHY its policy is what it is`).toBeGreaterThan(20);
      if (e.policy === "pin") {
        expect(e.value.length, `${name} is pinned but empty — an extractor returned nothing`).toBeGreaterThan(0);
        expect(e.source, `${name} is pinned but names no anchor`).toBeTruthy();
      }
    }
  });

  it("keeps the model list DISCOVER — s790 deleted that allow-list for a reason", () => {
    // The allow-list dropped `claude-opus-5`, the owner's most-used model, and the session then ran
    // the CLI default while every surface reported Opus 5. A pinned model list here would be the
    // same defect wearing a generated file's clothes.
    const models = capability("models");
    expect(models.policy).toBe("discover");
    expect(models.value).toEqual([]);
  });

  it("the stream formats stay HARDCODE — our parser is coupled to them", () => {
    expect(capability("streamFormats").policy).toBe("hardcode");
  });

  it("the pinned enums are the ones the app actually consumes", () => {
    // A manifest nothing reads is decoration. These are the three the launcher emits or renders.
    expect(CC_EFFORT_LEVELS).toContain("xhigh");
    expect(CC_EFFORT_LEVELS).not.toContain("auto"); // the invented value, s792
    expect(CC_HOOK_EVENTS).toContain("PreToolUse");
    expect(CC_HOOK_EVENTS.length).toBeGreaterThan(10);
    expect(CC_CLI_FLAGS).toContain("--model");
    expect(CC_CLI_FLAGS).toContain("--effort");
  });
});

describe("the gate scripts actually execute", () => {
  // s847 — the regression this exists for. `cc-capabilities.mjs` ended in
  //     if (import.meta.url === `file://${process.argv[1]}`) main();
  // On Windows argv[1] is `scripts\cc-capabilities.mjs` (relative, backslashes) while
  // `import.meta.url` is `file:///C:/...`, so main() NEVER ran: `pnpm cc:drift` printed nothing and
  // exited 0, and the live half below shelled out to it and read that 0 as "no drift". A gate whose
  // pass is indistinguishable from doing nothing is worse than no gate, so the FIRST thing asserted
  // is that the process produced output at all.
  //
  // Hermetic by construction: HOME/USERPROFILE point at an empty dir and PATH is emptied, so no
  // `claude` is found and the script takes its cheapest branch — which still PRINTS. No binary, no
  // 200 MB read, milliseconds, green on a fresh clone.
  const noClaude = () => {
    const home = mkdtempSync(join(tmpdir(), "cc-nohome-"));
    return { CLAUDE_BIN: "", HOME: home, USERPROFILE: home, PATH: "", Path: "" };
  };

  it("cc-capabilities.mjs reaches main() and says what it did", () => {
    const { code, out } = run(SCRIPT, ["--check"], noClaude());
    expect(out.trim(), "the script printed NOTHING — main() did not run").not.toBe("");
    expect(out).toContain("no `claude` binary found");
    expect(code).toBe(0); // no binary is reported, never failed: a fresh clone must still build
  });

  it("cc-drift-gate.mjs forwards the runner's output and exit code", () => {
    const { code, out } = run(GATE, [], noClaude());
    expect(out).toContain("no `claude` binary found");
    expect(code).toBe(0);
  });
});

describe("the drift gate fails on an edited manifest", () => {
  // Acceptance 3. The gate is pointed at a COPY of the committed manifest (`CC_MANIFEST_DIR`), so
  // the real one is never touched: clean copy => exit 0, one value edited => exit 1 naming the
  // entry. This needs the installed binary, because the comparison's other side is a fresh
  // extraction — so it rides the same CC_DRIFT=1 opt-in as the live check below.
  it.skipIf(!HAS_CLAUDE)(
    "passes on a clean copy and fails on a tampered one (opt-in: CC_DRIFT=1)",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "cc-manifest-"));
      const name = readdirSync(GENERATED).find((n) => /^cc-capabilities\.\d+\.\d+\.\d+\.json$/.test(n));
      expect(name, "no versioned manifest in src/generated").toBeTruthy();
      copyFileSync(join(GENERATED, name!), join(dir, name!));

      const clean = run(GATE, [], { CC_MANIFEST_DIR: dir });
      expect(clean.code, `clean copy should pass:\n${clean.out}`).toBe(0);

      const tampered = JSON.parse(readFileSync(join(dir, name!), "utf8"));
      tampered.entries.hookEvents.value.push("PreLunchBreak");
      writeFileSync(join(dir, name!), JSON.stringify(tampered, null, 2) + "\n", "utf8");

      const dirty = run(GATE, [], { CC_MANIFEST_DIR: dir });
      expect(dirty.code, "an edited manifest must fail the gate").toBe(1);
      expect(dirty.out).toContain("DRIFT");
      expect(dirty.out).toContain("hookEvents");
    },
    300_000,
  );
});

describe("drift against the INSTALLED claude binary", () => {
  it.skipIf(!HAS_CLAUDE)(
    "the manifest matches a fresh extraction (opt-in: CC_DRIFT=1 with claude installed)",
    () => {
      let out = "";
      let code = 0;
      try {
        out = execFileSync("node", [SCRIPT, "--check"], { encoding: "utf8", timeout: 120_000 });
      } catch (err) {
        const e = err as { status?: number; stdout?: string; stderr?: string };
        code = e.status ?? 1;
        out = `${e.stdout ?? ""}${e.stderr ?? ""}`;
      }
      expect(
        code,
        `cc-capabilities --check reported drift or failed:\n${out}\n\n` +
          "If Claude Code changed, regenerate: node scripts/cc-capabilities.mjs — and read the diff, " +
          "because a new hook event or effort level usually means a launcher surface is now incomplete.",
      ).toBe(0);
    },
    120_000,
  );

  it.runIf(!HAS_CLAUDE)("says plainly that no binary was consulted on this run", () => {
    // Not a pass dressed up as a check: this asserts the honest fact that the live comparison did
    // NOT happen here. Run it with:  CC_DRIFT=1 npx vitest run src/__tests__/cc-drift.test.ts
    // or directly:                   node scripts/cc-capabilities.mjs --check
    expect(HAS_CLAUDE).toBe(false);
  });
});
