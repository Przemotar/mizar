// s702 (#30): moved from src/components/CrossPaneSearch.test.tsx, where it shadowed its namesake in
// __tests__/. Not a duplicate in substance — that one renders the component, this one pins the
// PURE HELPERS underneath it. Named for its subject; not one assertion changed.
// @vitest-environment jsdom
//
// Test-net for parseSnippet — splits the backend's `…before<<match>>after…` search snippet into
// {text, highlight} segments for the result row. Pins plain text, a single match, leading/trailing
// matches, multiple matches, and the graceful unclosed-marker fallback. (formatMtime is locale/
// clock-dependent: the "no mtime → —" guard and, under fake timers, the B712 English weekday.)

import { describe, it, expect, vi, afterEach } from "vitest";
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
  afterEach(() => vi.useRealTimers());
  it("B712: a hit from this week shows an English weekday and the 24 h clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 3, 12, 0)); // Thu 3.12.2026
    const mon = new Date(2026, 10, 30, 14, 20).getTime() / 1000; // Mon 30.11 14:20
    expect(formatMtime(mon)).toBe("Mon 14:20");
  });
  it("B712: no Polish weekday on any day of the week", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 8, 23, 0));
    for (let back = 1; back < 7; back++) {
      const t = new Date(2026, 11, 8 - back, 9, 5).getTime() / 1000;
      expect(formatMtime(t)).toMatch(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) 09:05$/);
    }
  });
});
