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
import { summarizeBashEditDiff } from "@/lib/bash-edit-diff";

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

