// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { previewKind } from "../files/FileDrawer";

describe("previewKind — file-type → preview routing", () => {
  it("routes markdown extensions", () => {
    expect(previewKind("README.md")).toBe("markdown");
    expect(previewKind("notes.markdown")).toBe("markdown");
  });

  it("routes html extensions", () => {
    expect(previewKind("page.html")).toBe("html");
    expect(previewKind("legacy.htm")).toBe("html");
  });

  it("is case-insensitive", () => {
    expect(previewKind("FILE.MD")).toBe("markdown");
    expect(previewKind("INDEX.HTML")).toBe("html");
  });

  it("returns null for non-previewable types", () => {
    expect(previewKind("code.ts")).toBeNull();
    expect(previewKind("data.json")).toBeNull();
    expect(previewKind("img.png")).toBeNull();
    expect(previewKind("noextension")).toBeNull();
    expect(previewKind("archive.md.zip")).toBeNull();
  });
});
