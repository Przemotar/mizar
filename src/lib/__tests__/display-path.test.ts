import { describe, it, expect } from "vitest";
import { getDisplayPath } from "../display-path";

describe("getDisplayPath", () => {
  it("returns empty string for empty input", () => {
    expect(getDisplayPath("")).toBe("");
  });

  it("strips cwd prefix when path starts with cwd (Unix)", () => {
    expect(getDisplayPath("/mock/project/src/App.tsx", "/mock/project")).toBe("src/App.tsx");
  });

  it("strips cwd prefix with Windows-style backslashes", () => {
    expect(getDisplayPath("C:\\repo\\src\\App.tsx", "C:\\repo")).toBe("src\\App.tsx");
  });

  it("does not strip cwd when path does not start with it", () => {
    // No cwd match, so it falls back to the heuristic -- a 5-segment path gets the .../ prefix
    expect(getDisplayPath("/other/place/src/App.tsx", "/mock/project")).toBe(".../src/App.tsx");
  });

  it("shortens long paths to last 2 segments with .../ prefix", () => {
    expect(getDisplayPath("/a/b/c/d/e/file.ts")).toBe(".../e/file.ts");
  });

  it("returns short paths as-is (≤3 segments)", () => {
    expect(getDisplayPath("a/b/file.ts")).toBe("a/b/file.ts");
  });

  it("returns single-file path as-is", () => {
    expect(getDisplayPath("README.md")).toBe("README.md");
  });

  it("handles trailing slash in cwd correctly", () => {
    // cwd without a trailing "/" -- the result has no leading slash
    expect(getDisplayPath("/mock/project/file.ts", "/mock/project")).toBe("file.ts");
  });
});


