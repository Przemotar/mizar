// B324 (a)(d) (from the B320 builder, 2026-10-23): a call he declined at Claude Code's permission
// prompt was his own choice, not an error. (a) Its group header still counted "· 1 error". (d) The
// 250-a9 shot read doubled: the red "Declined echo one >> notes.txt" row, then Claude Code's
// "[Request interrupted by user for tool use]" row drawn as "Declined by you".

import { describe, it, expect } from "vitest";
import { buildGroupHeader, interruptRowKind, settleInterruptRows, type ToolBlock } from "@/lib/conversation-new";
import type { GroupItem } from "@/lib/action-grouping";
import type { RenderedMessage } from "@/lib/claude-session";

function block(toolName: string, id: string, input: Record<string, unknown>, result?: ToolBlock["result"]): ToolBlock {
  return { type: "tool_use", toolUseId: id, toolName, input, result } as ToolBlock;
}
const item = (b: ToolBlock): GroupItem => ({ kind: "tool", msgId: "m", block: b });

const NO =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
const declined = block("Bash", "d1", { command: "echo one >> notes.txt" }, { content: NO, isError: true });
const failed = block("Bash", "f1", { command: "pnpm build" }, { content: "Exit code 1\nerror TS2304", isError: true });
const ok = block("Bash", "o1", { command: "ls" }, { content: "a\nb", isError: false });
// Esc while the command ran: Claude Code's result is its interrupt text, not the decline answer.
const stopped = block("Bash", "s1", { command: "sleep 60" }, { content: "[Request interrupted by user for tool use]", isError: true });

describe("B324 (a) - a declined call is not an error in its group header", () => {
  it("a group of declines only counts no error", () => {
    expect(buildGroupHeader([item(declined)]).errors).toBe(0);
    const w = block("Write", "d2", { file_path: "/mock/alpha/notes.txt", content: "x" }, { content: NO, isError: true });
    expect(buildGroupHeader([item(declined), item(w)]).errors).toBe(0);
  });
  it("a real failure beside a decline still counts, and only it", () => {
    expect(buildGroupHeader([item(ok), item(declined), item(failed)]).errors).toBe(1);
  });
  it("a command stopped by Esc while it ran is still an error", () => {
    expect(buildGroupHeader([item(stopped)]).errors).toBe(1);
  });
});

const msg = (id: string, role: RenderedMessage["role"], contentBlocks: RenderedMessage["contentBlocks"]): RenderedMessage =>
  ({ id, role, contentBlocks, timestamp: 0, finalized: true }) as RenderedMessage;
const ask = msg("u0", "user", [{ type: "text", text: "Append one line to notes.txt." }]);
const echo = msg("u2", "user", [{ type: "text", text: "[Request interrupted by user for tool use]" }]);
const toolResultRow = msg("u1", "user", []);

describe("B324 (d) - the interrupt row after a declined call is not drawn again", () => {
  it("dropped when the call above it is declined (a tool_result row between draws nothing)", () => {
    const list = [ask, msg("a1", "assistant", [declined]), toolResultRow, echo];
    expect(interruptRowKind(list, 3)).toBe("echo");
    expect(settleInterruptRows(list).map((m) => m.id)).toEqual(["u0", "a1", "u1"]);
  });
  it("kept when there is no call right above it", () => {
    expect(interruptRowKind([ask, echo], 1)).toBeNull();
    expect(interruptRowKind([msg("a1", "assistant", [declined, { type: "text", text: "Ok, stopping." }]), echo], 1)).toBeNull();
  });
  it("a plain interrupt (Esc between calls) is never an echo", () => {
    const esc = msg("u3", "user", [{ type: "text", text: "[Request interrupted by user]" }]);
    expect(interruptRowKind([msg("a1", "assistant", [declined]), esc], 1)).toBeNull();
  });
  it("the list keeps its identity when nothing changes", () => {
    const list = [ask, msg("a1", "assistant", [ok])];
    expect(settleInterruptRows(list)).toBe(list);
  });
});

describe("B324 review - the row after a call stopped by Esc says interrupted, not declined", () => {
  it("a stopped or failed call above marks the row stoppedCall", () => {
    for (const call of [stopped, failed]) {
      const list = [ask, msg("a1", "assistant", [call]), echo];
      expect(interruptRowKind(list, 2)).toBe("stopped");
      const out = settleInterruptRows(list);
      expect(out[2]!.stoppedCall).toBe(true);
      expect(list[2]!.stoppedCall).toBeUndefined(); // a copy, the input is untouched
    }
  });
  // B358 (b): the question row already reads "You declined the question"; the line said it twice
  it("a declined question's interrupt row is an echo too (dropped)", () => {
    const q = block("AskUserQuestion", "q1", { questions: [] }, { content: NO, isError: true });
    const list = [ask, msg("a1", "assistant", [q]), echo];
    expect(interruptRowKind(list, 2)).toBe("echo");
    expect(settleInterruptRows(list)).toHaveLength(2);
  });
});
