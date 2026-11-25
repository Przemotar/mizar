#!/usr/bin/env node
/**
 * tui-drift-smoke — the gate that runs when Claude Code moves (T1728, s829).
 *
 * ## Why it exists
 *
 * The launcher PARSES `claude`'s terminal output. Thirteen releases shipped with a broken
 * AskUserQuestion parser and a green suite, because every parser test asked "does the parser parse
 * the screen I handed it?" — a question Claude Code cannot change the answer to. This asks the
 * other one: does Claude Code still DRAW these screens?
 *
 * ## What it runs, and what each leg proves
 *
 *   1. `vitest run src/lib/tui-drift.test.ts` with CC_TUI_DRIFT_BIN=1
 *        · recognition — every captured screen still parses (fails when OUR side regresses)
 *        · fixture age — which CC version drew each screen, vs the installed CLI (reported)
 *        · binary anchors — the CC-owned strings each screen is built from, looked up in the
 *          INSTALLED bundle and, when it is still on disk, in the bundle that drew the fixture.
 *          Only that two-binary comparison can say "drifted" rather than "not a literal".
 *   2. `cargo test --manifest-path src-tauri/Cargo.toml pty_transcript` — the workspace-trust
 *      dialog is parsed in Rust, and its blind `\r` answered "No, exit" on 2.1.269. Skipped with
 *      --no-cargo, and then SAID to be skipped rather than counted as covered.
 *
 * No `claude` session is spawned. Everything it reads is already on disk: the captures in
 * `src/lib/tui-fixtures/`, and the shipped single-file executables under
 * `~/.local/share/claude/versions/`.
 *
 * ## Usage
 *   node e2e/tui-drift-smoke.mjs              # both legs
 *   node e2e/tui-drift-smoke.mjs --no-cargo   # TS only (no Rust toolchain / cold target dir)
 *
 * Exit 0 = every leg green. Exit 1 = something is red; the last line names which.
 */
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LAUNCHER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WITH_CARGO = !process.argv.includes("--no-cargo");

function run(label, cmd, args, env = {}) {
  process.stdout.write(`\n── ${label} ──\n$ ${cmd} ${args.join(" ")}\n`);
  const r = spawnSync(cmd, args, {
    cwd: LAUNCHER,
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 64 * 1024 * 1024,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  process.stdout.write(out);
  // Verdict from CONTENT as well as status: a runner that cannot start exits non-zero with no
  // test output, and that is a different failure from a red test.
  if (r.error) return { ok: false, why: `${label}: could not run (${r.error.message})`, out };
  if (r.status !== 0) return { ok: false, why: `${label}: FAILED`, out };
  return { ok: true, why: null, out };
}

const legs = [];

legs.push(
  run(
    "parser fixtures + binary anchors",
    // vitest's own entry under this node, not `pnpm exec`: without a shell, Windows finds no
    // `pnpm` (it is `pnpm.cmd`) and the leg died with ENOENT before a test ran (B65).
    process.execPath,
    [join(LAUNCHER, "node_modules", "vitest", "vitest.mjs"), "run", "--reporter", "verbose", "src/lib/tui-drift.test.ts"],
    { CC_TUI_DRIFT_BIN: "1" },
  ),
);

if (WITH_CARGO) {
  legs.push(
    run("workspace-trust dialog (Rust)", "cargo", [
      "test",
      "--manifest-path",
      join(LAUNCHER, "src-tauri", "Cargo.toml"),
      "pty_transcript",
    ]),
  );
} else {
  process.stdout.write(
    "\n── workspace-trust dialog (Rust) ──\nSKIPPED (--no-cargo): the trust-dialog surface was NOT checked on this run.\n",
  );
}

// s829 — UNKNOWN PROVENANCE MUST BE LOUD, NOT TABULATED. A fixture whose header says
// `cc-version: unknown` cannot be compared across two binaries, so "no anchor was removed" says
// nothing about whether Claude Code still DRAWS that screen — the exact blind spot that let the
// AskUserQuestion parser rot for thirteen releases with a green suite. The age table already
// printed `unknown`, in the middle of forty lines of output; the verdict line, which is the only
// line anyone reads, did not. It does now.
const AGE_ROW = /^ {2}(\S+)\s+unknown\s+unknown\s*$/;
const unverifiable = (legs[0]?.out ?? "")
  .split("\n")
  .map((line) => line.match(AGE_ROW)?.[1])
  .filter(Boolean);

const failed = legs.filter((l) => !l.ok);
process.stdout.write("\n");
if (unverifiable.length) {
  process.stdout.write(
    `UNVERIFIABLE UNTIL RE-CAPTURED (${unverifiable.length}): ${unverifiable.join(", ")} — each carries ` +
      "`cc-version: unknown`, so no two-binary comparison can say whether the screen drifted; " +
      "recognition alone cannot. Capture steps: re-photograph the surface on a known `claude` " +
      "version and write that version into the fixture's `cc-version:` header.\n",
  );
}
if (failed.length === 0) {
  const caveats = [
    WITH_CARGO ? null : "Rust leg skipped — trust dialog unchecked",
    unverifiable.length ? `${unverifiable.length} fixture(s) UNVERIFIABLE: ${unverifiable.join(", ")}` : null,
  ].filter(Boolean);
  process.stdout.write(
    `TUI-DRIFT: green${caveats.length ? ` (${caveats.join("; ")})` : ""} — every parsed surface still recognises its captured screen, and no CC-owned anchor was removed.\n`,
  );
  process.exit(0);
}
process.stdout.write(
  `TUI-DRIFT: RED — ${failed.map((f) => f.why).join("; ")}${unverifiable.length ? `; and ${unverifiable.length} fixture(s) UNVERIFIABLE: ${unverifiable.join(", ")}` : ""}. A launcher surface has stopped recognising Claude Code; see the output above, fix the parser, then re-capture the fixture in src/lib/tui-fixtures/.\n`,
);
process.exit(1);
