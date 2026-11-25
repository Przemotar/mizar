// @vitest-environment jsdom
//
// jsdom is required by the merged `isDark` test (s702, #30): it reads the `.dark` class off <html>,
// which does not exist in the node environment this file used to run in.
import { afterEach, describe, it, expect } from "vitest";
import { colorFor, bgColorFor, isDark, type ClaudeColor } from "../claude-theme";

const ALL_COLORS: ClaudeColor[] = [
  "error", "success", "warning", "text", "dim", "secondaryText", "suggestion",
  "messageActionsBackground", "diffAdded", "diffRemoved", "diffAddedDimmed",
  "diffRemovedDimmed", "permission", "remember", "claude",
];

describe("colorFor", () => {
  it("returns undefined for undefined input", () => {
    expect(colorFor(undefined)).toBeUndefined();
  });

  it("returns a defined CSS value for every known color (no gaps in the switch)", () => {
    for (const c of ALL_COLORS) {
      const v = colorFor(c);
      expect(v, `colorFor(${c})`).toBeTypeOf("string");
      expect(v!.length).toBeGreaterThan(0);
    }
  });

  it("maps a few representative tokens", () => {
    expect(colorFor("error")).toContain("--lc-error");
    expect(colorFor("text")).toBe("var(--fg-primary)");
    expect(colorFor("dim")).toBe("var(--fg-muted)");
  });
});

describe("bgColorFor", () => {
  it("returns undefined for undefined input", () => {
    expect(bgColorFor(undefined)).toBeUndefined();
  });

  it("uses dedicated background tokens for diff + actions-background", () => {
    expect(bgColorFor("diffAdded")).toContain("--lc-diff-added-bg");
    expect(bgColorFor("diffRemoved")).toContain("--lc-diff-removed-bg");
    expect(bgColorFor("messageActionsBackground")).toBe("var(--bg-elevated)");
    // these intentionally differ from the foreground mapping
    expect(bgColorFor("diffAdded")).not.toBe(colorFor("diffAdded"));
  });

  it("falls back to colorFor for non-special colors", () => {
    expect(bgColorFor("error")).toBe(colorFor("error"));
    expect(bgColorFor("text")).toBe(colorFor("text"));
  });
});

// Merged from the duplicate flat copy (s702, #30). The colour maps above were pinned twice over;
// `isDark` — the switch every one of those colours actually hangs off — was pinned in the copy about
// to be deleted and nowhere else.
describe("isDark", () => {
  afterEach(() => document.documentElement.classList.remove("dark"));
  it("reflects the .dark class on <html>", () => {
    document.documentElement.classList.remove("dark");
    expect(isDark()).toBe(false);
    document.documentElement.classList.add("dark");
    expect(isDark()).toBe(true);
  });
});
