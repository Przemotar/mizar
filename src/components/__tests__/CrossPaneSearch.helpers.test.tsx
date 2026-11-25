// s702 (#30): moved from src/components/CrossPaneSearch.test.tsx, where it shadowed its namesake in
// __tests__/. Not a duplicate in substance — that one renders the component, this one pins the
// PURE HELPERS underneath it. Named for its subject; not one assertion changed.
// @vitest-environment jsdom
//
// Test-net for parseSnippet — splits the backend's `…before<<match>>after…` search snippet into
// {text, highlight} segments for the result row. Pins plain text, a single match, leading/trailing
// matches, multiple matches, and the graceful unclosed-marker fallback. (formatMtime is locale/
// clock-dependent — only its "no mtime → —" guard is asserted.)

import { describe, it, expect } from "vitest";
import { parseSnippet, formatMtime } from "@/components/command-palette/CrossPaneSearch";

describe("parseSnippet", () => {
  it("returns a single non-highlight segment for plain text", () => {
    expect(parseSnippet("just text")).toEqual([{ text: "just text", highlight: false }]);
  });
  it("splits before / match / after around a single <<...>>", () => {
    expect(parseSnippet("a<<match>>b")).toEqual([
      { text: "a", highlight: false },
      { text: "match", highlight: true },
      { text: "b", highlight: false },
    ]);
  });
  it("handles a leading and a trailing match", () => {
    expect(parseSnippet("<<x>>tail")).toEqual([
      { text: "x", highlight: true },
      { text: "tail", highlight: false },
    ]);
    expect(parseSnippet("head<<y>>")).toEqual([
      { text: "head", highlight: false },
      { text: "y", highlight: true },
    ]);
  });
  it("handles multiple matches in one snippet", () => {
    expect(parseSnippet("a<<x>>b<<y>>c")).toEqual([
      { text: "a", highlight: false },
      { text: "x", highlight: true },
      { text: "b", highlight: false },
      { text: "y", highlight: true },
      { text: "c", highlight: false },
    ]);
  });
  it("does not crash on an unclosed marker (keeps the leading text)", () => {
    const out = parseSnippet("keep<<unclosed");
    expect(out[0]).toEqual({ text: "keep", highlight: false });
  });
});

describe("formatMtime", () => {
  it("returns an em-dash for a missing mtime", () => {
    expect(formatMtime(0)).toBe("—");
  });
});
