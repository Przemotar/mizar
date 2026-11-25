// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { basename, scoreMatch } from "../command-palette/CommandPalette";

describe("basename", () => {
  it("returns the last path segment", () => {
    expect(basename("a/b/c.ts")).toBe("c.ts");
  });
  it("returns the whole string when there's no slash", () => {
    expect(basename("noslash")).toBe("noslash");
  });
});

describe("scoreMatch — palette fuzzy ranking", () => {
  it("matches everything on an empty needle", () => {
    expect(scoreMatch("anything", "")).toBe(1);
  });

  it("scores 0 when the needle isn't a substring", () => {
    expect(scoreMatch("foo/bar.ts", "zzz")).toBe(0);
  });

  it("is case-insensitive", () => {
    expect(scoreMatch("Foo/BAR.ts", "bar")).toBeGreaterThanOrEqual(100);
  });

  it("ranks basename-prefix > path-prefix > basename-contains > contains-elsewhere", () => {
    const basePrefix = scoreMatch("foo/bar.ts", "bar"); // basename starts with → 100+
    const pathPrefix = scoreMatch("foo/zzz.ts", "foo"); // full path starts with → 60+
    const baseContains = scoreMatch("foo/xbar.ts", "bar"); // basename includes → 40+
    const elsewhere = scoreMatch("afoo/x.ts", "foo"); // contains but no prefix → 20+
    expect(basePrefix).toBeGreaterThan(pathPrefix);
    expect(pathPrefix).toBeGreaterThan(baseContains);
    expect(baseContains).toBeGreaterThan(elsewhere);
    expect(elsewhere).toBeGreaterThan(0);
  });

  it("gives an earlier match a higher position bonus within the same tier", () => {
    // Both are 'contains-elsewhere' (tier 20); earlier index → larger bonus.
    const earlier = scoreMatch("afoobar/x.ts", "foo"); // idx 1
    const later = scoreMatch("aaaaaaafoo/x.ts", "foo"); // idx 7
    expect(earlier).toBeGreaterThan(later);
  });
});
