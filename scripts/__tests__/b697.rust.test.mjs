// B697 (run task 26; his question 28.11: may a public build record its own performance - "safely,
// without breaking the user's rules"): a public build records only when its user turns "Record
// performance on this computer" on (Settings > Interface, off by default; a marker file read at start);
// the file stays on the user's disk and only a Report a problem the user writes carries its last
// minutes. A dev build and his build:exe copy record as before (E21) and show no switch.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const TAURI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src-tauri");
const cargo = (filter) => spawnSync("cargo", ["test", "--lib", filter], { cwd: TAURI, encoding: "utf8", shell: process.platform === "win32" });

describe("B697: the recorder in a public build is the user's opt-in", () => {
  it("the opt-in marker is written and removed (Rust b697); the compiled-in rule holds (E21)", { timeout: 900_000 }, () => {
    for (const f of ["b697", "e21_the_recorder_is_compiled_in"]) {
      const r = cargo(f);
      const out = `${r.stdout}\n${r.stderr}`;
      expect(out, out.slice(-2000)).toMatch(/test result: ok\. 1 passed; 0 failed/);
    }
  });
});
