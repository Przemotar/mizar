// B346 (run task 22): /rename's custom title must outrank a later generated title, and a resumed tail
// keeps an earlier rename - done 2026-10-26 (merge c8c9f196) in Rust (pty_transcript.rs, tests b346_*).
// The run's test command is vitest, so this runs those Rust tests and requires them green. The '!' part
// was measured then (2.1.310): a bash-mode command runs a normal turn, not the local commands' no-turn class.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const TAURI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src-tauri");

describe("B346: a rename outranks a later generated title", () => {
  it("the Rust tests b346_* pass", { timeout: 900_000 }, () => {
    const r = spawnSync("cargo", ["test", "--lib", "b346"], { cwd: TAURI, encoding: "utf8", shell: process.platform === "win32" });
    const out = `${r.stdout}\n${r.stderr}`;
    expect(out, out.slice(-2000)).toMatch(/test result: ok\. [1-9]\d* passed; 0 failed/);
  });
});
