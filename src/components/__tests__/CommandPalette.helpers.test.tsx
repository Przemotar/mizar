// s702 (#30): this file used to sit at src/components/CommandPalette.test.tsx, shadowing its namesake in
// __tests__/. They were never duplicates in substance — that one renders the component, this one
// pins the PURE HELPERS it is built on. Naming it for what it covers resolves the pair without
// touching a single assertion.
// @vitest-environment jsdom
//
// Test-net for the command-palette fuzzy match scorer. Pins basename extraction and scoreMatch's
// ranking contract (basename-prefix > path-prefix > basename-contains > contains-anywhere), the
// empty-needle and no-match boundaries. Robust relative-ordering asserts (not brittle exact scores).

import { describe, it, expect } from "vitest";
import { basename, scoreMatch } from "@/components/command-palette/CommandPalette";

describe("basename", () => {
  it("returns the last path segment (or the whole string when no slash)", () => {
    expect(basename("src/lib/foo.ts")).toBe("foo.ts");
    expect(basename("foo.ts")).toBe("foo.ts");
    expect(basename("a/b/")).toBe(""); // trailing slash → empty segment
  });
});

describe("scoreMatch", () => {
  it("scores an empty needle as a match and a non-substring as zero", () => {
    expect(scoreMatch("anything", "")).toBe(1);
    expect(scoreMatch("config.ts", "zzz")).toBe(0);
  });

  it("is case-insensitive", () => {
    expect(scoreMatch("Config.TS", "config")).toBeGreaterThan(0);
  });

  it("ranks basename-prefix > path-prefix > basename-contains > contains-anywhere", () => {
    const basenamePrefix = scoreMatch("config.ts", "config"); // base startsWith → 100+
    const pathPrefix = scoreMatch("src/config.ts", "src"); // h startsWith → 60+
    const basenameContains = scoreMatch("myconfig.ts", "config"); // base includes → 40+
    const containsAnywhere = scoreMatch("src/deep/x.ts", "deep"); // else → 20+
    expect(basenamePrefix).toBeGreaterThan(pathPrefix);
    expect(pathPrefix).toBeGreaterThan(basenameContains);
    expect(basenameContains).toBeGreaterThan(containsAnywhere);
  });

  it("gives an earlier match a small position bonus over a later one (same tier)", () => {
    const early = scoreMatch("x deep y", "deep"); // idx 2
    const late = scoreMatch("xxxxxxxxxxxxxxxxxx deep", "deep"); // idx ~19
    expect(early).toBeGreaterThanOrEqual(late);
  });
});
