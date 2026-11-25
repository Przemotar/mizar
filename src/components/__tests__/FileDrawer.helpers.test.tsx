// s702 (#30): moved from src/components/FileDrawer.test.tsx, where it shadowed its namesake in
// __tests__/. Not a duplicate in substance — that one renders the component, this one pins the
// PURE HELPERS underneath it. Named for its subject; not one assertion changed.
// @vitest-environment jsdom
//
// Test-net for previewKind — decides how the file drawer renders a file (markdown / html / raw).
// Pins the extension detection (case-insensitive) and the null (raw) fallback.

import { describe, it, expect } from "vitest";
import { previewKind } from "@/components/files/FileDrawer";

describe("previewKind", () => {
  it("detects markdown and html by extension, case-insensitively", () => {
    expect(previewKind("README.md")).toBe("markdown");
    expect(previewKind("notes.markdown")).toBe("markdown");
    expect(previewKind("page.html")).toBe("html");
    expect(previewKind("page.HTM")).toBe("html");
    expect(previewKind("DOC.MD")).toBe("markdown");
  });
  it("returns null (raw view) for any other file type", () => {
    expect(previewKind("main.ts")).toBeNull();
    expect(previewKind("data.json")).toBeNull();
    expect(previewKind("noext")).toBeNull();
  });
});
