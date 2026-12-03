// B806 (3.12): a UI change's acceptance test is often a gate state (D0053), but the one-file test
// command ran every path in vitest, which finds no test in a gate state. A gate state now runs alone
// through the render gate. FAILS BEFORE: there was no runnerFor; a gate state went to vitest.
import { describe, expect, it } from "vitest";
import { runnerFor, rustModuleOf } from "../run-test.mjs";

describe("run-test: what runs a test file", () => {
  it("a gate state runs through the render gate", () => {
    expect(runnerFor("scripts/gate/states/89-b762-restore-frames.mjs")).toBe("gate");
    expect(runnerFor(["scripts", "gate", "states", "90-x.mjs"].join(String.fromCharCode(92)))).toBe("gate");
  });
  it("Rust runs in cargo, everything else in vitest (a gate helper is not a state)", () => {
    expect(runnerFor("src-tauri/src/git_cmds.rs")).toBe("cargo");
    expect(rustModuleOf("src-tauri/src/files/mod.rs")).toBe("files");
    expect(runnerFor("src/lib/__tests__/row-layout-height.b806.test.ts")).toBe("vitest");
    expect(runnerFor("scripts/gate/dist-fresh.mjs")).toBe("vitest");
    expect(runnerFor("scripts/__tests__/dist-fresh.b818.test.mjs")).toBe("vitest");
  });
});
