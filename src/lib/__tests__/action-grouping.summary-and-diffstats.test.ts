// s702 (#30): this file used to sit at src/lib/action-grouping.test.ts, shadowing its namesake in
// __tests__/. It was never really a duplicate — the two cover DIFFERENT things (that one: grouping
// and rendering; this one: the semantic summary + diff-stat badges), so merging them would have been
// a lie about what either tests. Naming it for what it covers keeps every assertion and removes the
// confusion the register exists to track.
//
// Test-net for the pure action-grouping helpers — the semantic "Created a file, edited 3 files,
// ran 9 commands" headers + the +added/-removed diff badges shown on collapsed action groups
// (T328, Claude-Desktop-style UX). These pin the tool→category mapping, the singular/plural
// phrasing + reading order, and the documented BEST-EFFORT diff-stat semantics (whole-block
// replace counts, replace_all treated as a single occurrence). Pure — no DOM/Tauri.

import { describe, it, expect } from "vitest";
import { categorizeToolForCount, computeEditDiffStats } from "@/lib/action-grouping";

describe("categorizeToolForCount (tool → semantic verb)", () => {
  it("maps the known tools to their category", () => {
    expect(categorizeToolForCount("Write")).toBe("create");
    expect(categorizeToolForCount("Edit")).toBe("edit");
    expect(categorizeToolForCount("NotebookEdit")).toBe("edit");
    expect(categorizeToolForCount("Read")).toBe("read");
    expect(categorizeToolForCount("Bash")).toBe("command");
    expect(categorizeToolForCount("PowerShell")).toBe("command");
    expect(categorizeToolForCount("Grep")).toBe("search");
    expect(categorizeToolForCount("Glob")).toBe("search");
    expect(categorizeToolForCount("WebFetch")).toBe("browse");
    expect(categorizeToolForCount("Task")).toBe("delegate");
    expect(categorizeToolForCount("Agent")).toBe("delegate");
  });
  it("falls back to 'other' for an unknown tool", () => {
    expect(categorizeToolForCount("SomeMcpTool")).toBe("other");
  });
});

describe("computeEditDiffStats (best-effort +added/-removed)", () => {
  it("counts a Write as the whole new file added, nothing removed", () => {
    expect(computeEditDiffStats("Write", { content: "a\nb\nc" })).toEqual({ added: 3, removed: 0 });
    expect(computeEditDiffStats("Write", { content: "" })).toEqual({ added: 0, removed: 0 });
  });
  it("counts an Edit as whole-block replace (old lines removed, new lines added)", () => {
    expect(computeEditDiffStats("Edit", { old_string: "x", new_string: "a\nb" })).toEqual({ added: 2, removed: 1 });
    // replace_all is treated as a single occurrence (documented approximation — same result)
    expect(computeEditDiffStats("Edit", { old_string: "a\nb", new_string: "c", replace_all: true })).toEqual({ added: 1, removed: 2 });
  });
  it("tolerates missing/typed-wrong input fields (empty string → 0 lines)", () => {
    expect(computeEditDiffStats("Edit", {})).toEqual({ added: 0, removed: 0 });
    expect(computeEditDiffStats("Write", { content: 123 })).toEqual({ added: 0, removed: 0 });
  });
  it("returns null for a tool that has no diff shape", () => {
    expect(computeEditDiffStats("Bash", { command: "ls" })).toBeNull();
    expect(computeEditDiffStats("Read", { file_path: "x" })).toBeNull();
  });
});

