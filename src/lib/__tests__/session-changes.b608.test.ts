// B608 (report 2026-11-24-1415): Changes "This session" says what it cannot see - files Bash, git,
// a subagent or another app wrote are counted beside the list, with a way to the Uncommitted scope.
import { describe, expect, it } from "vitest";
import { unseenNote } from "../session-changes";
import type { SessionChanges } from "../ipc/changes";

const at = "2026-11-24T14:15:00.000Z";
const answer = (files: number, unseen: SessionChanges["unseen"]): SessionChanges => ({
  files: Array.from({ length: files }, (_, i) => ({ path: `src/f${i}.ts`, status: "M", added: 1, removed: 0, too_large: false, binary: false, before_source: "backup", also_changed_by: [] })),
  since: at,
  has_backups: true,
  outside: 0,
  reason: null,
  unseen,
});

describe("E6: the Changes list says which files it cannot see", () => {
  it("counts the files git shows changed beside the listed ones and names them on hover", () => {
    const n = unseenNote("session", answer(4, { count: 12, uncommitted: 3, since: at, sample: ["a.json", "b.md"] }));
    expect(n).not.toBeNull();
    expect(n!.text).toContain("Not listed: 12 files changed in this folder");
    expect(n!.title.split("\n")).toEqual(["a.json", "b.md", "and 10 more"]);
    expect(n!.uncommitted).toBe(3);
  });

  it("speaks when the list is empty but the folder changed (a Bash-only session)", () => {
    const n = unseenNote("session", answer(0, { count: 1, uncommitted: 1, since: at, sample: ["gen.json"] }));
    expect(n!.text).toContain("1 file changed in this folder");
    expect(n!.title).toBe("gen.json");
  });

  it("the last turn counts from his message", () => {
    expect(unseenNote("turn", answer(1, { count: 2, uncommitted: 0, since: at, sample: [] }))!.text).toContain("since your message at");
  });

  it("says nothing when nothing is unseen, and never in the Uncommitted scope", () => {
    expect(unseenNote("session", answer(3, { count: 0, uncommitted: 0, since: at, sample: [] }))).toBeNull();
    expect(unseenNote("session", answer(3, null))).toBeNull();
    expect(unseenNote("uncommitted", answer(3, { count: 5, uncommitted: 5, since: at, sample: [] }))).toBeNull();
  });
});
