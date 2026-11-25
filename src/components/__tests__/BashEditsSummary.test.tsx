// @vitest-environment jsdom
//
// s835 (owner, live) — the files a Bash command edited are visible WITHOUT expanding the widget.
//
// MEASURED on this session's jsonl: a Bash call that edited files through a python script attaches
// `toolUseResult.bashEditDiff` = {files:[{filePath, hunks:[{oldStart,oldLines,newStart,newLines,
// lines[]}]}], moreFiles}. The launcher attaches it as `result.meta` and rendered it only inside
// the expanded widget (level 2); at level 1 the row said "Ran <description>" and the level-0 group
// summary counted Edit/Write calls only. The terminal two pixels below listed the files under the
// command — which is how he noticed.

import { describe, it, expect, afterEach } from "vitest";
import { cleanup } from "@testing-library/react";
import { buildSemanticHeader, aggregateGroupDiffStats, type GroupItem } from "@/lib/action-grouping";
import { summarizeBashEditDiff } from "@/lib/bash-edit-diff";
import type { RenderedBlock } from "@/lib/claude-session";

/** Trimmed from the real record: 4 files, one hunk each, one line changed per file. */
const BASH_EDIT_DIFF = {
  files: [
    {
      filePath: "/repo/CLAUDE.md",
      hunks: [{ oldStart: 35, oldLines: 2, newStart: 35, newLines: 2, lines: [" kept", "-old line", "+new line"] }],
    },
    {
      filePath: "/repo/archive/cases/ops-cases.md",
      hunks: [{ oldStart: 339, oldLines: 1, newStart: 339, newLines: 2, lines: [" kept", "+added line"] }],
    },
    {
      filePath: "/repo/attention/ledger-2026-09.jsonl",
      hunks: [{ oldStart: 136, oldLines: 1, newStart: 136, newLines: 2, lines: [" kept", "+added line"] }],
    },
    {
      filePath: "/repo/decisions/ledger/decided-events.jsonl",
      hunks: [{ oldStart: 1203, oldLines: 1, newStart: 1203, newLines: 2, lines: [" kept", "+added line"] }],
    },
  ],
  moreFiles: 0,
};

const bashBlock = (): Extract<RenderedBlock, { type: "tool_use" }> => ({
  type: "tool_use",
  toolUseId: "toolu_bash",
  toolName: "Bash",
  input: { command: "python3 /tmp/edit.py", description: "Apply the rule edits" },
  result: { content: "ok", isError: false, meta: { bashEditDiff: BASH_EDIT_DIFF } },
});

const editBlock = (path: string): Extract<RenderedBlock, { type: "tool_use" }> => ({
  type: "tool_use",
  toolUseId: `toolu_edit_${path}`,
  toolName: "Edit",
  input: { file_path: path, old_string: "a", new_string: "b" },
  result: { content: "ok", isError: false },
});

const toolItem = (block: Extract<RenderedBlock, { type: "tool_use" }>): GroupItem => ({
  kind: "tool",
  msgId: "m1",
  block,
});

afterEach(cleanup);

describe("summarizeBashEditDiff", () => {
  it("counts per file and in total, and keeps the basename for a one-line row", () => {
    const s = summarizeBashEditDiff({ bashEditDiff: BASH_EDIT_DIFF })!;
    expect(s.files).toHaveLength(4);
    expect(s.files[0]).toMatchObject({ name: "CLAUDE.md", added: 1, removed: 1 });
    expect(s.added).toBe(4);
    expect(s.removed).toBe(1);
  });

  it("is null when the call edited nothing — the common case", () => {
    expect(summarizeBashEditDiff(undefined)).toBeNull();
    expect(summarizeBashEditDiff({})).toBeNull();
    expect(summarizeBashEditDiff({ bashEditDiff: { files: [] } })).toBeNull();
  });
});

// "level 1 - the Bash row" rendered the Classic ToolActionRow, removed with Classic (2026-10-05).

describe("level 0 — the group summary", () => {
  it("counts the files a Bash command edited as edits", () => {
    expect(buildSemanticHeader([toolItem(bashBlock())])).toContain("Edited 4 files");
  });

  it("a file edited by BOTH an Edit call and the Bash command counts once", () => {
    const header = buildSemanticHeader([
      toolItem(editBlock("/repo/CLAUDE.md")),
      toolItem(bashBlock()),
    ]);
    // 1 Edit call + 4 bash files, one of which is the same file -> 4, not 5
    expect(header).toContain("Edited 4 files");
  });

  it("the +/- totals include the lines the Bash command changed", () => {
    expect(aggregateGroupDiffStats([toolItem(bashBlock())])).toEqual({ added: 4, removed: 1 });
  });

  it("a group with no bash edits is unchanged", () => {
    const header = buildSemanticHeader([toolItem(editBlock("/repo/a.md"))]);
    expect(header).toContain("Edited a file");
  });
});
