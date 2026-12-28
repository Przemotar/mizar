// B250 (QA run against real Claude Code 2.1.303, 2026-10-19) - how a tool call is summarised in its
// row and in its group's header. Record shapes are the ones Claude Code writes (anonymised paths).
//   A4  (C01, C02, C04, C15): a call still waiting for permission was drawn as done ("Created
//       long.txt +120") above the card asking about it.
//   A11 (C19): a failed NotebookEdit read "Edited nb.ipynb +1" and joined the totals; a replaced
//       cell counted no removed line.
//   B10 (C23): a persisted output read "output 533 lines" (the note plus its 2 KB preview).
//   B20 (C26): a failed command said only "exit 3"; the stderr line explaining it needed a click.
//   A20 (C18): `sed -i` (no output) read "output 1 line" - CC's empty-output placeholder.

import { describe, it, expect } from "vitest";
import { awaitsApproval, buildGroupHeader, rowStat, rowTitle, type ToolBlock } from "@/lib/conversation-new";
import type { GroupItem } from "@/lib/action-grouping";

function block(toolName: string, id: string, input: Record<string, unknown>, result?: ToolBlock["result"]): ToolBlock {
  return { type: "tool_use", toolUseId: id, toolName, input, result } as ToolBlock;
}
const item = (b: ToolBlock): GroupItem => ({ kind: "tool", msgId: "m", block: b });
const headerText = (items: GroupItem[]) => buildGroupHeader(items).phrases.map((p) => p.text).join(" · ");

const LONG = Array.from({ length: 120 }, (_, i) => `row ${i + 1}`).join("\n");
const writeLong = block("Write", "w1", { file_path: "/mock/qa/C04/long.txt", content: LONG });
const writeShort = block("Write", "w2", { file_path: "/mock/qa/C04/short.txt", content: "hi" });
const C04_PERMISSION = "Do you want to create long.txt?\n/mock/qa/C04/long.txt";

describe("B250 A4 - a call with no result yet is not drawn as done", () => {
  it("a pending Write has no +/- count", () => {
    expect(rowStat(writeLong)).toBeNull();
  });
  it("a pending Write says it waits for approval when the card asks about it, else that it runs", () => {
    expect(rowTitle(writeLong, { awaitingApproval: true }).verb).toBe("Waiting for approval: create");
    expect(rowTitle(writeShort).verb).toBe("Creating");
  });
  it("only the call the permission card names waits for approval", () => {
    expect(awaitsApproval(writeLong, C04_PERMISSION)).toBe(true);
    expect(awaitsApproval(writeShort, C04_PERMISSION)).toBe(false);
    expect(awaitsApproval(writeLong, null)).toBe(false);
    const done = { ...writeLong, result: { content: "File created", isError: false } } as ToolBlock;
    expect(awaitsApproval(done, C04_PERMISSION)).toBe(false);
  });
  it("a pending command says Running, not Ran, and matches a card that shows its command", () => {
    const echo = block("Bash", "b1", { command: "echo qa > note-a.txt", description: "Write note" });
    expect(rowTitle(echo).verb).toBe("Running");
    expect(awaitsApproval(echo, "Bash command\n\n  echo qa > note-a.txt\n  Write note\n\nDo you want to proceed?")).toBe(true);
  });
  it("the group header counts only calls with results (C04: not 'Created 2 files')", () => {
    expect(headerText([item(writeLong), item(writeShort)])).toBe("Creating 2 files");
    expect(buildGroupHeader([item(writeLong)]).phrases.some((p) => p.diff)).toBe(false);
  });
  it("a pending command that would write a file does not count as an edit (C01)", () => {
    const echo = block("Bash", "b1", { command: "echo qa > note-a.txt" });
    expect(headerText([item(echo)])).toBe("Running a command");
  });
  it("B573 (j) / B585 (17): a finished redirect is a command run, as Claude Code says it; sed -i still edits", () => {
    const echo = block("Bash", "b1", { command: "echo qa > note-a.txt" }, { content: "", isError: false });
    expect(headerText([item(echo)])).toBe("Ran a command");
    const sed = block("Bash", "b2", { command: "sed -i 's/a/b/' notes/plan.md" }, { content: "", isError: false });
    expect(headerText([item(sed)])).toBe("Edited plan.md · ran a command");
    const failed = block("Bash", "b4", { command: "sed -i 's/a/b/' notes.txt" }, { content: 'Exit code 1\nsed: 1: "notes.txt": extra characters', isError: true });
    expect(headerText([item(failed)])).toMatch(/^Ran a command/);
    // review: a file the group also created, or named as `./x`, is not a second file
    const write = block("Write", "w1", { file_path: "/mock/qa/note-a.txt", content: "qa" }, { content: "File created", isError: false });
    expect(headerText([item(echo), item(write)])).toBe("Created note-a.txt · ran a command");
    const dot = block("Bash", "b3", { command: "echo x > ./notes/plan.md" }, { content: "", isError: false });
    expect(headerText([item(sed), item(dot)])).toBe("Edited plan.md · ran 2 commands");
  });
});

// NotebookEdit's result as Claude Code writes it: the notebook before and after, as JSON text.
const NB_BEFORE = JSON.stringify({ cells: [{ id: "cell-0", cell_type: "code", source: ["print(1)"], metadata: {}, outputs: [] }], nbformat: 4, nbformat_minor: 5, metadata: {} });
const NB_AFTER = NB_BEFORE.replace("print(1)", "print(2)");
const nbFailed = block("NotebookEdit", "n1", { notebook_path: "/mock/qa/C19/nb.ipynb", new_string: "print(2)" }, {
  content: "<tool_use_error>InputValidationError: NotebookEdit failed due to the following issue:\nThe required parameter `new_source` is missing</tool_use_error>",
  isError: true,
});
const nbOk = block("NotebookEdit", "n2", { notebook_path: "/mock/qa/C19/nb.ipynb", cell_id: "cell-0", new_source: "print(2)", edit_mode: "replace" }, {
  content: "Updated cell cell-0 with print(2)",
  isError: false,
  meta: { new_source: "print(2)", cell_id: "cell-0", cell_type: "code", language: "python", edit_mode: "replace", error: "", notebook_path: "/mock/qa/C19/nb.ipynb", original_file: NB_BEFORE, updated_file: NB_AFTER },
});

describe("B250 A11 - a failed edit is not an edit", () => {
  it("a failed NotebookEdit says the edit failed, with the reason and no counts", () => {
    expect(rowTitle(nbFailed).verb).toBe("Edit failed");
    expect(rowStat(nbFailed)).toEqual({ kind: "error", text: "The required parameter `new_source` is missing" });
  });
  it("a replaced cell counts its old source as removed (+1 -1)", () => {
    expect(rowStat(nbOk)).toEqual({ kind: "diff", added: 1, removed: 1 });
  });
  it("the group's totals leave the failed edit out", () => {
    const h = buildGroupHeader([item(nbFailed), item(nbOk)]);
    expect(h.errors).toBe(1);
    expect(h.phrases).toEqual([{ text: "Edited nb.ipynb", diff: { added: 1, removed: 1 } }]);
  });
  it("holds for Edit and Write too: a failed one has no counts and stays out of the totals", () => {
    const edit = block("Edit", "e1", { file_path: "/mock/qa/a.txt", old_string: "x\ny", new_string: "z" }, {
      content: "<tool_use_error>String to replace not found in file.\nString: x</tool_use_error>",
      isError: true,
    });
    const write = block("Write", "e2", { file_path: "/mock/qa/b.txt", content: "a\nb" }, {
      content: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.",
      isError: true,
    });
    expect(rowStat(edit)).toEqual({ kind: "error", text: "String to replace not found in file." });
    // B320: a declined write reads "Declined", with no stat, and the header says so.
    expect(rowTitle(write).verb).toBe("Declined");
    expect(rowStat(write)).toBeNull();
    expect(headerText([item(edit), item(write)])).toBe("Declined a call");
    expect(buildGroupHeader([item(edit), item(write)]).errors).toBe(1); // B324 (a): the decline is not one
  });
});

describe("B250 B10 / B20 / A20 - a command's stat tells what its output was", () => {
  it("a persisted output names CC's size and that it was saved to a file (C23)", () => {
    const preview = Array.from({ length: 529 }, (_, i) => String(i + 1)).join("\n");
    const seq = block("Bash", "s1", { command: "seq 1 60000" }, {
      content: `<persisted-output>\nOutput too large (340.7KB). Full output saved to: /mock/qa/tool-results/b3aibrp9p.txt\n\nPreview (first 2KB):\n${preview}\n...\n</persisted-output>`,
      isError: false,
      meta: { stdout: "", stderr: "", interrupted: false, isImage: false },
    });
    expect(rowStat(seq)).toEqual({ kind: "text", text: "output 340.7KB · saved to file" });
  });
  it("a failed command shows its first stderr line after the exit code (C26)", () => {
    const fail = block("Bash", "f1", { command: `node -e "console.error('qa failure'); process.exit(3)"` }, {
      content: "Exit code 3\nqa failure",
      isError: true,
      meta: { stdout: "", stderr: "qa failure", interrupted: false, isImage: false },
    });
    expect(rowStat(fail)).toEqual({ kind: "error", text: "exit 3 · qa failure" });
    const noMeta = { ...fail, result: { content: "Exit code 3\n\nqa failure", isError: true } } as ToolBlock;
    expect(rowStat(noMeta)).toEqual({ kind: "error", text: "exit 3 · qa failure" });
  });
  it("a long stderr line is cut", () => {
    const long = "x".repeat(200);
    const fail = block("Bash", "f2", { command: "false" }, { content: `Exit code 1\n${long}`, isError: true });
    const s = rowStat(fail);
    expect(s?.kind).toBe("error");
    expect(s && "text" in s ? s.text.length : 0).toBeLessThanOrEqual(60);
    expect(s && "text" in s ? s.text.endsWith("…") : false).toBe(true);
  });
  it("a command that printed nothing has no output count (C18)", () => {
    const sed = block("Bash", "d1", { command: "sed -i 's/gamma/GAMMA/' notes.txt" }, {
      content: "(Bash completed with no output)",
      isError: false,
      meta: { stdout: "", stderr: "", interrupted: false, isImage: false, noOutputExpected: true },
    });
    expect(rowStat(sed)).toBeNull();
    const noMeta = { ...sed, result: { content: "(Bash completed with no output)", isError: false } } as ToolBlock;
    expect(rowStat(noMeta)).toBeNull();
  });
});
