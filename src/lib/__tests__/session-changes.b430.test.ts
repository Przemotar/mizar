import { describe, expect, it } from "vitest";
import type { RenderedMessage } from "@/lib/claude-session";
import { MAX_DRAWN_ROWS, clockOf, fileDiffFromChange, fileDiffFromGit, splitPath, touchedSummary } from "@/lib/session-changes";
import { chipNumbers, useChangesViewStore } from "@/stores/changesViewStore";

const user = (id: string, text: string, originLabel?: string): RenderedMessage => ({
  id,
  role: "user",
  contentBlocks: [{ type: "text", text }],
  timestamp: 0,
  finalized: true,
  originLabel: originLabel ?? null,
});
const tool = (id: string, toolName: string, input: Record<string, unknown>, isError = false): RenderedMessage => ({
  id,
  role: "assistant",
  contentBlocks: [{ type: "tool_use", toolUseId: id, toolName, input, result: { content: "ok", isError } }],
  timestamp: 0,
  finalized: true,
});

describe("B430 touchedSummary", () => {
  const cwd = "C:\\mock\\alpha";
  it("counts distinct files inside the working dir, and the last turn's own", () => {
    const msgs = [
      user("u1", "start"),
      tool("t1", "Write", { file_path: "C:/mock/alpha/src/a.ts", content: "one\ntwo\n" }),
      tool("t2", "Edit", { file_path: "C:\\mock\\alpha\\src\\a.ts", old_string: "one", new_string: "uno" }),
      tool("t3", "Read", { file_path: "C:/mock/alpha/src/b.ts" }),
      tool("t4", "Edit", { file_path: "C:/mock/beta/x.ts", old_string: "a", new_string: "b" }),
      user("u2", "next"),
      tool("t5", "NotebookEdit", { notebook_path: "C:/mock/alpha/n.ipynb", new_source: "x" }),
      tool("t6", "Edit", { file_path: "C:/mock/alpha/failed.ts", old_string: "a", new_string: "b" }, true),
      user("u3", "a task notification", "Task"),
    ];
    const s = touchedSummary(msgs, cwd);
    expect(s.files).toBe(2);
    expect(s.added).toBe(4); // 2 written + 1 edited + 1 notebook
    expect(s.removed).toBe(1);
  });
  it("B573 (c): an edit still waiting for his approval (no result yet) is not counted", () => {
    const pending: RenderedMessage = {
      id: "p1", role: "assistant", timestamp: 0, finalized: true,
      contentBlocks: [{ type: "tool_use", toolUseId: "p1", toolName: "Write", input: { file_path: "C:/mock/alpha/new.ts", content: "a\nb\n" } }],
    };
    expect(touchedSummary([pending], cwd)).toEqual({ files: 0, added: 0, removed: 0 });
  });

  it("is empty for a conversation that wrote nothing", () => {
    expect(touchedSummary([user("u", "hi")], cwd)).toEqual({ files: 0, added: 0, removed: 0 });
  });
});

describe("B430 drawn diffs", () => {
  it("takes Rust's hunks as they are (the list counted the same rows)", () => {
    const { diff, more } = fileDiffFromChange({
      path: "a.ts",
      status: "M",
      hunks: [[{ t: "ctx", old: 1, new: 1, text: "a" }, { t: "del", old: 2, new: null, text: "b" }, { t: "add", old: null, new: 2, text: "B" }]],
      added: 1,
      removed: 1,
      more_rows: 7,
      too_large: false,
      binary: false,
      before_source: "backup",
    });
    expect(diff.hunks[0]!.map((r) => r.t)).toEqual(["ctx", "del", "add"]);
    expect([diff.added, diff.removed, more]).toEqual([1, 1, 7]);
  });
  it("caps git's text at MAX_DRAWN_ROWS rows", () => {
    const body = Array.from({ length: MAX_DRAWN_ROWS + 500 }, (_, i) => "+line " + i).join("\n");
    const { diff, more } = fileDiffFromGit("n.ts", `@@ -0,0 +1,${MAX_DRAWN_ROWS + 500} @@\n${body}\n`);
    expect(diff.hunks.reduce((n, h) => n + h.length, 0)).toBe(MAX_DRAWN_ROWS);
    expect(more).toBe(500);
    expect(diff.added).toBe(MAX_DRAWN_ROWS + 500);
  });
});

describe("B430 helpers", () => {
  it("splits a path into its folder and name", () => {
    expect(splitPath("src/routes/users.ts")).toEqual({ dir: "src/routes/", name: "users.ts" });
    expect(splitPath("README.md")).toEqual({ dir: "", name: "README.md" });
  });
  it("prints a clock time or nothing", () => {
    expect(clockOf(null)).toBe("");
    expect(clockOf("not a time")).toBe("");
    expect(clockOf(new Date(2026, 10, 2, 9, 5).toISOString())).toBe("09:05");
  });
  it("the chip shows Rust's numbers until a new call lands", () => {
    const st = useChangesViewStore.getState();
    st.setSummary("t", { files: 2, added: 10, removed: 4 });
    st.setExact("t", {
      files: [
        { path: "a", status: "M", added: 3, removed: 1, too_large: false, binary: false, before_source: "backup", also_changed_by: [] },
        { path: "b", status: "A", added: 5, removed: 0, too_large: false, binary: false, before_source: "none", also_changed_by: [] },
      ],
      since: null,
      has_backups: true,
      outside: 0,
      reason: null,
    });
    expect(chipNumbers(useChangesViewStore.getState().byTab.t)).toMatchObject({ files: 2, added: 8, removed: 1 });
    st.setSummary("t", { files: 3, added: 12, removed: 4 });
    expect(chipNumbers(useChangesViewStore.getState().byTab.t)).toMatchObject({ files: 3, added: 12, removed: 4 });
  });
});
