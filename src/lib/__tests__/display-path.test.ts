import { describe, it, expect } from "vitest";
import { getDisplayPath, getBasename, formatFileSize } from "../display-path";

describe("getDisplayPath", () => {
  it("returns empty string for empty input", () => {
    expect(getDisplayPath("")).toBe("");
  });

  it("strips cwd prefix when path starts with cwd (Unix)", () => {
    expect(getDisplayPath("/home/user/project/src/App.tsx", "/home/user/project")).toBe("src/App.tsx");
  });

  it("strips cwd prefix with Windows-style backslashes", () => {
    expect(getDisplayPath("C:\\repo\\src\\App.tsx", "C:\\repo")).toBe("src\\App.tsx");
  });

  it("does not strip cwd when path does not start with it", () => {
    // No cwd match, so it falls back to the heuristic -- a 5-segment path gets the .../ prefix
    expect(getDisplayPath("/other/place/src/App.tsx", "/home/user/project")).toBe(".../src/App.tsx");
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
    expect(getDisplayPath("/home/user/project/file.ts", "/home/user/project")).toBe("file.ts");
  });
});

describe("getBasename", () => {
  it("returns empty for empty input", () => {
    expect(getBasename("")).toBe("");
  });

  it("returns basename z Unix path", () => {
    expect(getBasename("/home/user/file.ts")).toBe("file.ts");
  });

  it("returns basename z Windows path", () => {
    expect(getBasename("C:\\repo\\src\\App.tsx")).toBe("App.tsx");
  });

  it("returns the path as-is when there is no separator", () => {
    expect(getBasename("filename")).toBe("filename");
  });

  it("handles mixed separators", () => {
    expect(getBasename("a/b\\c/file.ts")).toBe("file.ts");
  });

  // Merged from the duplicate flat copy (s702, #30). It pinned CURRENT BEHAVIOUR, not a feature:
  // getBasename("a/b/") splits to ["a","b",""] → last is "" → falls back to the whole path. File
  // paths from Read/Edit/Write never end in a separator, so the edge is benign — but an unpinned
  // quirk is one a future refactor "fixes" by accident.
  it("[current behaviour] a trailing separator yields the whole path, not the dir name", () => {
    expect(getBasename("a/b/")).toBe("a/b/");
  });
});

describe("formatFileSize", () => {
  it("returns B for bytes < 1024", () => {
    expect(formatFileSize(0)).toBe("0 B");
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(1023)).toBe("1023 B");
  });

  it("returns KB for kilobytes", () => {
    expect(formatFileSize(1024)).toBe("1.0 KB");
    expect(formatFileSize(1536)).toBe("1.5 KB");
    expect(formatFileSize(1024 * 1023)).toBe("1023.0 KB");
  });

  it("returns MB for megabytes", () => {
    expect(formatFileSize(1024 * 1024)).toBe("1.0 MB");
    expect(formatFileSize(1024 * 1024 * 5.5)).toBe("5.5 MB");
  });

  it("returns GB for gigabytes with 2 decimal places", () => {
    expect(formatFileSize(1024 * 1024 * 1024)).toBe("1.00 GB");
    expect(formatFileSize(1024 * 1024 * 1024 * 2.456)).toBe("2.46 GB");
  });
});
