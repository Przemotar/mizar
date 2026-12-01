// B690 (run task 25): Mizar started from cargo's `deps` folder (his Desktop shortcut until 28.11) has no
// session host beside it, so every session ran without one and nothing said why. host_client::
// deps_build_warning names the binary to start instead (Rust test b690_*); the window shows it in a row
// under the top bar (gate 79d-b690-launch-warning) and the app log says it once at start.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const TAURI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src-tauri");

describe("B690: a launcher in cargo's deps folder says so", () => {
  it("the Rust test b690 passes", { timeout: 900_000 }, () => {
    const r = spawnSync("cargo", ["test", "--lib", "b690"], { cwd: TAURI, encoding: "utf8", shell: process.platform === "win32" });
    const out = `${r.stdout}\n${r.stderr}`;
    expect(out, out.slice(-2000)).toMatch(/test result: ok\. 1 passed; 0 failed/);
  });
});
