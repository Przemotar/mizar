// B312 / B314 (Mac QA run against real Claude Code 2.1.309, 2026-10-23), tool rows and group headers.
//   B312 (C28): a PreToolUse hook that blocks a call (exit 2, its stderr the reason). Claude Code
//       answers the call with an is_error tool_result shaped
//         "PreToolUse:<Tool> hook error: [<the hook's command>]: <the hook's stderr>"
//       (measured in CC 2.1.282 transcripts; a hook can also put its own "[name] " tag first:
//         "PreToolUse:Bash hook error: [guard] <reason>"). The row read red "Ran echo forbidden ·
//       error · PreToolUse:Bash hook error: [node …" - the reason cut behind the command line, and
//       "Ran" said the command ran.
//   B314 (C17, C43): two pending Edits of one file read "Editing 2 files"; an MCP tool's group read
//       "Mcp__everything__echo".

import { describe, it, expect } from "vitest";
import { buildGroupHeader, rowStat, rowTitle, toolDisplayName, type ToolBlock } from "@/lib/conversation-new";
import { hookBlock } from "@/lib/tool-result-extras";
import type { GroupItem } from "@/lib/action-grouping";

function block(toolName: string, id: string, input: Record<string, unknown>, result?: ToolBlock["result"]): ToolBlock {
  return { type: "tool_use", toolUseId: id, toolName, input, result } as ToolBlock;
}
const item = (b: ToolBlock): GroupItem => ({ kind: "tool", msgId: "m", block: b });
const headerText = (items: GroupItem[]) => buildGroupHeader(items).phrases.map((p) => p.text).join(" · ");

const REASON = "Blocked by the QA hook: the word forbidden is not allowed";
const HOOK_TEXT = `PreToolUse:Bash hook error: [node "$CLAUDE_PROJECT_DIR/.claude/hooks/block.mjs"]: ${REASON}`;
const blocked = block("Bash", "b1", { command: "echo forbidden", description: "Echo the word" }, { content: HOOK_TEXT, isError: true });

describe("B312 - a call a PreToolUse hook blocked reads as the hook's refusal", () => {
  it("parses Claude Code's hook-error text: the event, the tool, the hook and the reason", () => {
    expect(hookBlock(HOOK_TEXT)).toEqual({
      event: "PreToolUse",
      tool: "Bash",
      hook: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/block.mjs"',
      reason: REASON,
    });
  });
  it("a hook's own [tag] before its reason (no colon after the bracket)", () => {
    expect(hookBlock("PreToolUse:Bash hook error: [guard] Needs the user's consent: ask first.")).toMatchObject({
      hook: "guard",
      reason: "Needs the user's consent: ask first.",
    });
  });
  it("a hook command with brackets of its own keeps the reason whole", () => {
    expect(hookBlock("PreToolUse:Write hook error: [[ -f /opt/x ] && node /opt/guard.js]: Not here.")).toMatchObject({
      hook: "[ -f /opt/x ] && node /opt/guard.js",
      reason: "Not here.",
    });
  });
  it("a tag's reason keeps its own brackets", () => {
    expect(hookBlock("PreToolUse:Bash hook error: [guard] Needs consent: see [docs]: here")).toMatchObject({
      hook: "guard",
      reason: "Needs consent: see [docs]: here",
    });
  });
  it("a multi-line hook command is split off whole", () => {
    expect(hookBlock("PreToolUse:Bash hook error: [node /opt/a.js &&\n  node /opt/b.js]: Not now.")).toMatchObject({
      hook: "node /opt/a.js &&\n  node /opt/b.js",
      reason: "Not now.",
    });
  });
  it("an MCP tool's own error that starts '<Word> hook error:' is not a hook's refusal", () => {
    const git = block("mcp__repo__commit", "g1", { message: "x" }, { content: "Git hook error: pre-commit failed", isError: true });
    expect(rowTitle(git).verb).toBe("repo · commit");
    expect(rowStat(git)).toEqual({ kind: "error", text: "error" });
    // nor one naming another tool
    const other = block("mcp__repo__commit", "g2", { message: "x" }, { content: "PreToolUse:Bash hook error: [h] no", isError: true });
    expect(rowTitle(other).verb).toBe("repo · commit");
    // the MCP tool's own refusal is one
    const own = block("mcp__repo__commit", "g3", { message: "x" }, { content: "PreToolUse:mcp__repo__commit hook error: [h] no", isError: true });
    expect(rowTitle(own).verb).toBe("Hook blocked");
  });
  it("text that is not a hook error is null", () => {
    expect(hookBlock("Exit code 1\nboom")).toBeNull();
    expect(hookBlock("")).toBeNull();
  });
  it("the row says a hook blocked it, never 'Ran'", () => {
    const t = rowTitle(blocked);
    expect(t.verb).toBe("Hook blocked");
    expect(t.name).toBe("echo forbidden");
    // The tooltip carries the reason whole.
    expect(t.full).toContain(REASON);
  });
  it("the stat is the hook's reason, not its command line", () => {
    expect(rowStat(blocked)).toEqual({ kind: "error", text: REASON });
  });
  it("a long reason is cut at the end, its start kept", () => {
    const long = `Blocked: ${"x".repeat(200)}`;
    const b = block("Bash", "b2", { command: "rm /opt/x" }, { content: `PreToolUse:Bash hook error: [node /opt/h.js]: ${long}`, isError: true });
    const s = rowStat(b);
    expect(s?.kind).toBe("error");
    expect(s && s.kind !== "diff" && s.text.startsWith("Blocked: xxx")).toBe(true);
    expect(rowTitle(b).full).toContain(long);
  });
  it("a blocked edit reads the same way, not 'Edit failed'", () => {
    const e = block("Write", "w1", { file_path: "/mock/proj/Temp/x.txt", content: "x" }, {
      content: "PreToolUse:Write hook error: [bash /opt/guard.sh]: BLOCKED by the guard: Temp/ is generated.",
      isError: true,
    });
    expect(rowTitle(e).verb).toBe("Hook blocked");
    expect(rowStat(e)).toEqual({ kind: "error", text: "BLOCKED by the guard: Temp/ is generated." });
  });
  it("the group header says a hook blocked the command; it did not run", () => {
    expect(headerText([item(blocked)])).toBe("Hook blocked a command");
    expect(buildGroupHeader([item(blocked)]).errors).toBe(1);
    const ran = block("Bash", "b3", { command: "ls" }, { content: "a\nb", isError: false });
    expect(headerText([item(ran), item(blocked)])).toBe("Ran a command · hook blocked a command");
  });
});

describe("B314 - group headers count files, and name an MCP tool by server and tool", () => {
  const pendingEdit = (id: string, path: string) => block("Edit", id, { file_path: path, old_string: "a", new_string: "b" });
  it("two pending edits of one file are one file", () => {
    expect(headerText([item(pendingEdit("e1", "/mock/a.ts")), item(pendingEdit("e2", "/mock/a.ts"))])).toBe("Editing 1 file");
    expect(headerText([item(pendingEdit("e1", "/mock/a.ts")), item(pendingEdit("e2", "/mock/b.ts"))])).toBe("Editing 2 files");
  });
  it("pending reads and writes count distinct paths too", () => {
    const r = (id: string) => block("Read", id, { file_path: "/mock/a.ts" });
    const w = (id: string) => block("Write", id, { file_path: "/mock/new.ts", content: "x" });
    expect(headerText([item(r("r1")), item(r("r2"))])).toBe("Reading 1 file");
    expect(headerText([item(w("w1")), item(w("w2"))])).toBe("Creating 1 file");
  });
  it("an MCP tool's id reads '<server> · <tool>'", () => {
    expect(toolDisplayName("mcp__everything__echo")).toBe("everything · echo");
    expect(toolDisplayName("mcp__claude_ai_Docs__read_file")).toBe("claude_ai_Docs · read_file");
    expect(toolDisplayName("ScheduleWakeup")).toBe("ScheduleWakeup");
  });
  it("the header names it so, without capitalising the server", () => {
    const mcp = (id: string) => block("mcp__everything__echo", id, { message: "hi" }, { content: "Echo: hi", isError: false });
    expect(headerText([item(mcp("m1"))])).toBe("everything · echo");
    expect(headerText([item(mcp("m1")), item(mcp("m2"))])).toBe("everything · echo x2");
  });
  it("the row's title uses the same name", () => {
    const m = block("mcp__everything__echo", "m1", { message: "hi" }, { content: "Echo: hi", isError: false });
    expect(rowTitle(m)).toMatchObject({ verb: "everything · echo", name: 'message: "hi"' }); // B497: the arguments as Claude Code prints them
  });
});
