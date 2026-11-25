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
import {
  categorizeToolForCount,
  buildSemanticHeader,
  computeEditDiffStats,
  aggregateGroupDiffStats,
  readResultBytes,
} from "@/lib/action-grouping";
import type { GroupItem } from "@/lib/action-grouping";

const toolItem = (toolName: string, input: Record<string, unknown> = {}): GroupItem => ({
  kind: "tool",
  msgId: "m1",
  block: { type: "tool_use", toolUseId: `${toolName}-${Math.min(0, 0)}`, toolName, input },
});
const textItem = (): GroupItem => ({ kind: "text", msgId: "m1", block: { type: "text", text: "narration" }, itemKey: "k" });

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

describe("buildSemanticHeader (aggregated count sentence)", () => {
  it("returns 'No actions' when there are no tool items", () => {
    expect(buildSemanticHeader([])).toBe("No actions");
    expect(buildSemanticHeader([textItem()])).toBe("No actions"); // text/thinking are not actions
  });
  it("uses singular phrasing for a single call, plural for many", () => {
    expect(buildSemanticHeader([toolItem("Write")])).toBe("Created a file");
    expect(buildSemanticHeader([toolItem("Bash"), toolItem("Bash")])).toBe("Ran 2 commands");
    expect(buildSemanticHeader([toolItem("Grep")])).toBe("Searched code");
    expect(buildSemanticHeader([toolItem("Grep"), toolItem("Glob")])).toBe("Searched code 2 times");
  });
  it("renders categories in the fixed reading order (create→edit→read→command→…)", () => {
    const items = [toolItem("Bash"), toolItem("Write"), toolItem("Read"), toolItem("Edit")];
    expect(buildSemanticHeader(items)).toBe("Created a file, Edited a file, Read a file, Ran a command");
  });
  it("counts only tool items, ignoring interleaved narration text", () => {
    expect(buildSemanticHeader([toolItem("Write"), textItem(), toolItem("Edit")])).toBe("Created a file, Edited a file");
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

describe("aggregateGroupDiffStats (sum across a group, tools only)", () => {
  it("sums edit/write deltas and skips non-diff tools + text items", () => {
    const items = [
      toolItem("Write", { content: "a\nb\nc" }), // +3
      toolItem("Edit", { old_string: "x\ny", new_string: "z" }), // +1 -2
      toolItem("Bash", { command: "ls" }), // no diff
      textItem(), // ignored
    ];
    expect(aggregateGroupDiffStats(items)).toEqual({ added: 4, removed: 2 });
  });
  it("is zero for a group with no edit/write tools", () => {
    expect(aggregateGroupDiffStats([toolItem("Read"), toolItem("Bash")])).toEqual({ added: 0, removed: 0 });
  });
});

describe("readResultBytes (per-row weight on a collapsed Read group, s804)", () => {
  const ok = (content: string) => ({ content, isError: false });

  it("measures the bytes a read actually brought back", () => {
    expect(readResultBytes("Read", ok("abc"))).toBe(3);
    // Non-ASCII must be counted in BYTES, not characters -- the figure is a weight, and the paths
    // this app reads are full of non-ASCII prose.
    expect(readResultBytes("Read", ok("äé"))).toBe(4);
  });

  it("says nothing rather than something wrong", () => {
    // Still running — no result yet.
    expect(readResultBytes("Read", undefined)).toBeNull();
    // A failed read's "content" is an error message, not the file.
    expect(readResultBytes("Read", { content: "ENOENT", isError: true })).toBeNull();
    // Not a read at all.
    expect(readResultBytes("Bash", ok("total 0"))).toBeNull();
    // Structured (non-string) content — nothing to weigh.
    expect(readResultBytes("Read", { content: [{ type: "image" }], isError: false })).toBeNull();
    expect(readResultBytes("Read", ok("   "))).toBeNull();
  });

  it("skips the summary results whose text is a sentence, not the bytes", () => {
    // These would otherwise report the weight of the words "Read image", which is not a file size.
    expect(readResultBytes("Read", ok("Read image 1200x800"))).toBeNull();
    expect(readResultBytes("Read", ok("Read PDF pages 1-5"))).toBeNull();
    expect(readResultBytes("Read", ok("Read 12 cells"))).toBeNull();
  });
});
