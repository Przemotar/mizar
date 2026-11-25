// T1402: pins for the @path token detector + smart-paste threshold + path ranking.
import { describe, it, expect } from "vitest";
import { activeAtToken, rankPathMatches } from "./at-token";

describe("activeAtToken", () => {
  it("fires at input start", () => {
    expect(activeAtToken("@src", 4)).toEqual({ filter: "src", start: 0 });
  });
  it("fires mid-message at a word boundary", () => {
    expect(activeAtToken("fix @too", 8)).toEqual({ filter: "too", start: 4 });
  });
  it("keeps slashes and dots in the filter (paths)", () => {
    expect(activeAtToken("@src/lib/a.ts", 13)).toEqual({ filter: "src/lib/a.ts", start: 0 });
  });
  it("does NOT fire for an email-like mid-word @", () => {
    expect(activeAtToken("mail me@example.com", 19)).toBeNull();
  });
  it("does NOT fire once the token is left behind (whitespace after)", () => {
    expect(activeAtToken("@src done", 9)).toBeNull();
  });
  it("empty filter right after @", () => {
    expect(activeAtToken("@", 1)).toEqual({ filter: "", start: 0 });
  });
});

describe("rankPathMatches", () => {
  const paths = ["src/lib/tauri.ts", "src/components/TabStrip.tsx", "tools/tauri.conf.json", "README.md"];
  it("basename prefix beats path substring", () => {
    expect(rankPathMatches(paths, "tauri")[0]).toBe("src/lib/tauri.ts");
  });
  it("no filter returns head of list", () => {
    expect(rankPathMatches(paths, "", 2)).toHaveLength(2);
  });
  it("no match → empty", () => {
    expect(rankPathMatches(paths, "zzz")).toHaveLength(0);
  });
});
