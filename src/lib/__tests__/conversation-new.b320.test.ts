// B320 (from the B312 builders, 2026-10-23): a call the operator declined at Claude Code's permission
// prompt. Claude Code answers it with an is_error tool_result "The user doesn't want to proceed with
// this tool use. ..." (DECLINED_RE). The row read "Ran rm -rf /mock/alpha/Temp declined" and the group
// header "Ran a command · 1 error": nothing ran. Modelled on B312's hook refusal.

import { describe, it, expect } from "vitest";
import { buildGroupHeader, rowStat, rowTitle, type ToolBlock } from "@/lib/conversation-new";
import type { GroupItem } from "@/lib/action-grouping";

function block(toolName: string, id: string, input: Record<string, unknown>, result?: ToolBlock["result"]): ToolBlock {
  return { type: "tool_use", toolUseId: id, toolName, input, result } as ToolBlock;
}
const item = (b: ToolBlock): GroupItem => ({ kind: "tool", msgId: "m", block: b });
const headerText = (items: GroupItem[]) => buildGroupHeader(items).phrases.map((p) => p.text).join(" · ");

const NO =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
const rm = block("Bash", "d1", { command: "rm -rf /mock/alpha/Temp", description: "Remove Temp" }, { content: NO, isError: true });

describe("B320 - a call declined at the permission prompt reads as declined", () => {
  it("the row says 'Declined <command>', never 'Ran'", () => {
    const t = rowTitle(rm);
    expect(t.verb).toBe("Declined");
    expect(t.name).toBe("rm -rf /mock/alpha/Temp");
  });
  it("no stat repeats it (the verb says it; the row keeps its error style)", () => {
    expect(rowStat(rm)).toBeNull();
  });
  it("the group header says the command was declined, not that it ran", () => {
    expect(headerText([item(rm)])).toBe("Declined a command");
    expect(buildGroupHeader([item(rm)]).errors).toBe(0); // B324 (a): the maintainer's choice, not an error
    const ls = block("Bash", "d2", { command: "ls" }, { content: "a\nb", isError: false });
    expect(headerText([item(ls), item(rm)])).toBe("Ran a command · declined a command");
  });
  it("a declined write reads the same way, not 'Create failed', and is out of the file totals", () => {
    const w = block("Write", "d3", { file_path: "/mock/alpha/notes.txt", content: "a\nb" }, { content: NO, isError: true });
    expect(rowTitle(w).verb).toBe("Declined");
    expect(rowStat(w)).toBeNull();
    expect(headerText([item(w)])).toBe("Declined a call");
    expect(headerText([item(w), item(rm)])).toBe("Declined 2 calls");
  });
  it("the 'clarify' variant (a reason typed after the no) is a decline too", () => {
    const b = block("Bash", "d4", { command: "git push" }, {
      content: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to proceed, the user said:\nnot yet",
      isError: true,
    });
    expect(rowTitle(b).verb).toBe("Declined");
  });
  it("Claude Code's 'Error: ' form is a decline too", () => {
    const b = block("Bash", "d6", { command: "rm x" }, { content: `Error: ${NO}`, isError: true });
    expect(rowTitle(b).verb).toBe("Declined");
  });
  it("a failed command whose output only quotes the phrase still reads 'Ran ... error'", () => {
    const f = block("Bash", "d7", { command: "pnpm vitest run" }, {
      content: `Exit code 1\nFAIL b320 > expected "The user doesn't want to proceed with this tool use." to match`,
      isError: true,
    });
    expect(rowTitle(f).verb).toBe("Ran");
    expect(rowStat(f)?.kind).toBe("error");
    expect(headerText([item(f)])).toBe("Ran tests");
    const g = block("Bash", "d8", { command: "grep -r rejected /mock/logs" }, {
      content: "Exit code 2\n/mock/logs/a.jsonl: The tool use was rejected (eg. if it was a file edit",
      isError: true,
    });
    expect(rowTitle(g).verb).toBe("Ran");
  });
  it("a command that failed on its own still reads 'Ran' with its exit code", () => {
    const f = block("Bash", "d5", { command: "false" }, { content: "Exit code 1", isError: true });
    expect(rowTitle(f).verb).toBe("Ran");
    expect(headerText([item(f)])).toBe("Ran a command");
  });
});
