// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatMtime, parseSnippet } from "../command-palette/CrossPaneSearch";

describe("parseSnippet — <<match>> highlight segmentation", () => {
  it("returns a single non-highlight segment for plain text", () => {
    expect(parseSnippet("just text")).toEqual([{ text: "just text", highlight: false }]);
  });

  it("splits a single match into before / match / after", () => {
    expect(parseSnippet("a<<b>>c")).toEqual([
      { text: "a", highlight: false },
      { text: "b", highlight: true },
      { text: "c", highlight: false },
    ]);
  });

  it("handles a match at the start", () => {
    expect(parseSnippet("<<x>>y")).toEqual([
      { text: "x", highlight: true },
      { text: "y", highlight: false },
    ]);
  });

  it("handles multiple matches", () => {
    expect(parseSnippet("a<<b>>c<<d>>e")).toEqual([
      { text: "a", highlight: false },
      { text: "b", highlight: true },
      { text: "c", highlight: false },
      { text: "d", highlight: true },
      { text: "e", highlight: false },
    ]);
  });

  it("degrades gracefully on an unclosed marker", () => {
    expect(parseSnippet("a<<b")).toEqual([
      { text: "a", highlight: false },
      { text: "<<b", highlight: false },
    ]);
  });

  it("returns no segments for an empty snippet", () => {
    expect(parseSnippet("")).toEqual([]);
  });
});

describe("formatMtime", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-29T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("returns a dash for a falsy timestamp", () => {
    expect(formatMtime(0)).toBe("—");
  });

  it("returns a non-empty label for a recent timestamp", () => {
    const oneHourAgo = Math.floor((Date.now() - 3600_000) / 1000);
    expect(formatMtime(oneHourAgo).length).toBeGreaterThan(0);
  });

  it("returns a date label for an old timestamp", () => {
    const tenDaysAgo = Math.floor((Date.now() - 10 * 86_400_000) / 1000);
    expect(formatMtime(tenDaysAgo)).toMatch(/\d/);
  });
});
