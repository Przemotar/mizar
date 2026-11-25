// s837 point 10 (owner, shot 3) — the group header said "Created a file, Edited 17 files, Ran a
// command" for a turn that created ONE file and changed ONE with `sed`. The count came from paths
// parsed out of the command text, and a `git commit -- <17 paths>` pathspec counted as 17 edits.
//
// The fixture is that turn's shape.

import { describe, expect, it } from "vitest";
import { buildSemanticHeader, type GroupItem } from "@/lib/action-grouping";

const COMMITTED = Array.from({ length: 17 }, (_, i) => `docs/file-${i}.md`).join(" ");

const items: GroupItem[] = [
  {
    kind: "tool",
    block: {
      toolUseId: "toolu_write",
      toolName: "Write",
      input: { file_path: "/repo/NEW-NOTE.md", content: "x" },
      result: { content: "ok", isError: false },
    },
  },
  {
    kind: "tool",
    block: {
      toolUseId: "toolu_bash",
      toolName: "Bash",
      input: {
        command: `sed -i '' 's/1/2/' NEXT-ID.json && git add -A && git commit -m "x" -- ${COMMITTED}`,
      },
      result: { content: "", isError: false },
    },
  },
] as unknown as GroupItem[];

describe("group header edit count (s837 point 10)", () => {
  it("counts the file the command actually changed, not the files it committed", () => {
    const header = buildSemanticHeader(items);
    expect(header).toContain("Created a file");
    expect(header).toContain("Edited a file");
    expect(header).toContain("Ran a command");
    expect(header).not.toContain("17");
  });
});
