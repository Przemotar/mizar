// Named after the Rust module whose tests it runs (git_cmds.rs holds the main B696 test), so a JS
// test runner given that module's path finds it.
// B696 (run task 4): the acceptance test of the security fixes lives in Rust; this runs it from the
// JavaScript test runner. The B696 tests: a repository's own filter program never runs on Mizar's
// git status (with its control: plain git does run it), filter names read from the repo config and
// its includes, curl -q first, the rebuild source only for a binary built inside it, atomic writes
// keep the file's mode, old pasted images pruned.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const TAURI = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("B696: the security review's findings outside A-F", () => {
  it("the Rust tests of every fix pass", { timeout: 900_000 }, () => {
    const r = spawnSync("cargo", ["test", "--lib", "b696"], { cwd: TAURI, encoding: "utf8", shell: process.platform === "win32" });
    const out = `${r.stdout}\n${r.stderr}`;
    expect(out, out.slice(-3000)).toMatch(/test result: ok\. [4-9] passed; 0 failed/);
    expect(r.status).toBe(0);
  });
  it("curl -q and the rebuild source's rule have their tests too", { timeout: 900_000 }, () => {
    for (const filter of ["quota::", "rebuild::tests::a_standalone_clone"]) {
      const r = spawnSync("cargo", ["test", "--lib", filter], { cwd: TAURI, encoding: "utf8", shell: process.platform === "win32" });
      expect(r.status, `${r.stdout}\n${r.stderr}`.slice(-3000)).toBe(0);
    }
  });
});
