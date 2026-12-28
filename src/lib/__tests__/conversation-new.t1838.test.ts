// T1838 - the New conversation style's selectors, one test per rule the owner stated (s849
// 14:30-15:11). FAILS BEFORE: none of these functions existed; the Classic header said "Read 2
// files, Edited a file, Ran 2 commands" with no diff, no errors and no duration.

import { describe, it, expect } from "vitest";
import {
  buildGroupHeader,
  commandKind,
  formatDuration,
  rowStat,
  toolDurationMs,
  type ToolBlock,
} from "@/lib/conversation-new";
import type { GroupItem } from "@/lib/action-grouping";
import type { ObservabilityEvent } from "@/lib/tauri";

const S = "s1";

function tool(toolName: string, id: string, input: Record<string, unknown>, result?: Partial<ToolBlock["result"]> & { content?: string }): ToolBlock {
  return {
    type: "tool_use",
    toolUseId: id,
    toolName,
    input,
    result: result === undefined ? { content: "ok", isError: false } : ({ content: "ok", isError: false, ...result } as ToolBlock["result"]),
  };
}

const item = (b: ToolBlock): GroupItem => ({ kind: "tool", msgId: "m", block: b });

const result = (id: string, turn: number, ts: number, bytes: number): ObservabilityEvent => ({
  kind: "tool_result",
  session_id: S,
  tool_use_id: id,
  bytes,
  is_error: false,
  turn,
  timestamp: ts,
});
const toolEv = (id: string, name: string, turn: number, ts: number): ObservabilityEvent => ({
  kind: "tool",
  session_id: S,
  tool_use_id: id,
  tool_name: name,
  summary: "",
  turn,
  timestamp: ts,
});

describe("group header lists the actions (owner 14:52)", () => {
  it("reads, one edit with its diff, a script and tests - first phrase capitalised", () => {
    const h = buildGroupHeader([
      item(tool("Read", "r1", { file_path: "/a/Sheet.tsx" })),
      item(tool("Read", "r2", { file_path: "/a/Sheet.test.tsx" })),
      item(tool("Edit", "e1", { file_path: "/a/Sheet.tsx", old_string: "a", new_string: "b\nc" })),
      item(tool("Bash", "b1", { command: "python3 tools/tally.py" })),
      item(tool("Bash", "b2", { command: "pnpm vitest run" })),
    ]);
    expect(h.phrases.map((p) => p.text)).toEqual(["Read Sheet.tsx and Sheet.test.tsx", "edited Sheet.tsx", "ran a script and tests"]);
    expect(h.phrases[1]!.diff).toEqual({ added: 2, removed: 1 });
    expect(h.errors).toBe(0);
  });

  it("names up to three files, counts more, and counts two of one name", () => {
    const reads = (...paths: string[]) => buildGroupHeader(paths.map((p, i) => item(tool("Read", `r${i}`, { file_path: p })))).phrases[0]!.text;
    expect(reads("/a/one.ts", "/a/two.ts", "/a/three.ts")).toBe("Read one.ts, two.ts and three.ts");
    expect(reads("/a/one.ts", "/a/two.ts", "/a/three.ts", "/a/four.ts")).toBe("Read 4 files");
    expect(reads("/a/index.ts", "/b/index.ts")).toBe("Read 2 files");
  });

  it("counts errors for the red 'N error' and knows a running group", () => {
    const h = buildGroupHeader([
      item(tool("Bash", "b1", { command: "pnpm lint" }, { isError: true, content: "Exit code 1" })),
      { kind: "tool", msgId: "m", block: { type: "tool_use", toolUseId: "b2", toolName: "Bash", input: { command: "ls" } } },
    ]);
    expect(h.errors).toBe(1);
    expect(h.running).toBe(true);
    // B250 A4: the call with no result yet is running, not "ran".
    expect(h.phrases.map((p) => p.text)).toEqual(["Ran lint", "running a command"]);
  });
});

describe("per-row stat right after the name (owner 14:48 / 14:50)", () => {
  it("a full read shows its line count and no range", () => {
    const b = tool("Read", "r", { file_path: "/a.ts" }, { content: "1\n2\n3\n" });
    expect(rowStat(b)).toEqual({ kind: "text", text: "3 lines" });
  });

  it("a partial read shows 'lines 40-120 of 188' from Claude Code's own metadata", () => {
    const b = tool(
      "Read",
      "r",
      { file_path: "/a.ts", offset: 40, limit: 81 },
      { content: "x", meta: { file: { numLines: 81, startLine: 40, totalLines: 188 } } },
    );
    expect(rowStat(b)).toEqual({ kind: "text", text: "lines 40-120 of 188" });
  });

  it("a partial read without the total says the range only - never an invented total", () => {
    const b = tool("Read", "r", { file_path: "/a.ts", offset: 10, limit: 2 }, { content: "a\nb" });
    expect(rowStat(b)).toEqual({ kind: "text", text: "lines 10-11" });
  });

  it("an edit shows +/-, tests their pass count, an error its exit code, a script its output size", () => {
    expect(rowStat(tool("Edit", "e", { file_path: "/a", old_string: "x", new_string: "y\nz" }))).toEqual({ kind: "diff", added: 2, removed: 1 });
    expect(rowStat(tool("Bash", "t", { command: "pnpm vitest run" }, { content: "Tests  2734 passed | 4 skipped" }))).toEqual({
      kind: "passed",
      text: "2734 passed",
    });
    expect(rowStat(tool("Bash", "l", { command: "pnpm lint" }, { isError: true, content: "Exit code 1\n3 errors" }))).toEqual({
      kind: "error",
      // B250 B20: the line that explains the failure follows the exit code.
      text: "exit 1 · 3 errors",
    });
    expect(rowStat(tool("Bash", "s", { command: "python3 x.py" }, { content: "a\nb\nc" }))).toEqual({ kind: "text", text: "output 3 lines" });
  });
});

describe("command kinds", () => {
  it("tells tests, lint, build, git and scripts apart", () => {
    expect(commandKind("cargo test --all")).toBe("tests");
    expect(commandKind("npx tsc -b")).toBe("lint");
    expect(commandKind("pnpm build")).toBe("build");
    expect(commandKind("git status")).toBe("git");
    expect(commandKind("node scripts/x.mjs --flag")).toBe("script");
    expect(commandKind("ls -la")).toBe("command");
  });
});

describe("durations", () => {
  it("formats the mock's scale", () => {
    expect(formatDuration(300)).toBe("0.3 s");
    expect(formatDuration(42_000)).toBe("42 s");
    expect(formatDuration(75_000)).toBe("1m 15s");
    expect(formatDuration(null)).toBe("");
  });

  it("a call's duration is its result minus its call; unknown stays null", () => {
    const ev = [toolEv("a", "Read", 1, 100), result("a", 1, 400, 10)];
    expect(toolDurationMs(ev, "a")).toBe(300);
    expect(toolDurationMs(ev, "missing")).toBeNull();
  });
});
