// E22 / B643 part 2: the hotspot measurement - which commits are fixes, which files are source, and
// the fix count per file read from `git log --name-only --format=%x01%s`.
import { describe, it, expect } from "vitest";
import { fixCounts, isFix, isSource } from "../hotspots.mjs";

describe("E22 B643: hotspots", () => {
  it("a fix names a backlog line or says fix; checkpoints and releases are not fixes", () => {
    expect(isFix("B639: keys typed with the focus nowhere go to the active pane")).toBe(true);
    expect(isFix("T1850: the error sound")).toBe(true);
    expect(isFix("s845: a probe")).toBe(true);
    expect(isFix("docs: fixed a typo in the README")).toBe(true);
    expect(isFix("run: checkpoint after task 31")).toBe(false);
    expect(isFix("release 0.1.90")).toBe(false);
    expect(isFix("docs: the launch plan")).toBe(false);
  });

  it("source files only: no tests, no generated code, no docs", () => {
    expect(isSource("src/shell.css")).toBe(true);
    expect(isSource("src-tauri/src/lib.rs")).toBe(true);
    expect(isSource("src/components/__tests__/X.test.tsx")).toBe(false);
    expect(isSource("src/generated/cc-capabilities.2.1.331.json")).toBe(false);
    expect(isSource("docs/x.md")).toBe(false);
    expect(isSource("src-tauri/src/lib_tests.rs")).toBe(true);
  });

  it("counts each fix commit once per file it touched", () => {
    const log = "\u0001B1: a fix\n\nsrc/a.ts\nsrc/b.css\n\u0001run: checkpoint\n\nsrc/a.ts\n\u0001B2: another\n\nsrc/a.ts\nsrc/a.ts\nREADME.md\n";
    expect(Object.fromEntries(fixCounts(log))).toEqual({ "src/a.ts": 2, "src/b.css": 1 });
  });
});
