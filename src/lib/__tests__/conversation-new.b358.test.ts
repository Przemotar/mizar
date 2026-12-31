// B358 (a) (from the B324 builder): a command stopped by Esc while it ran read "Ran sleep 60 error"
// and its group "Ran a command · 1 error" - he stopped it, it did not fail. MEASURED in real
// transcripts (Claude Code 2.1.3xx): a stopped command's result is
// "<error>Command was aborted before completion</error>" (is_error), another tool's
// "Request was aborted."; the "[Request interrupted by user for tool use]" text is the row after.
// FAILS BEFORE: rowStat said exit / error, the header counted 1 error; isStoppedByUser did not exist.
import { describe, it, expect } from "vitest";
import { buildGroupHeader, interruptRowKind, isDeclined, isStoppedByUser, rowStat, type ToolBlock } from "@/lib/conversation-new";
import type { RenderedMessage } from "@/lib/claude-session";
import { INTERRUPT_PENDING_TEXT } from "@/lib/interrupt-restore";
import type { GroupItem } from "@/lib/action-grouping";

const block = (toolName: string, id: string, input: Record<string, unknown>, result?: ToolBlock["result"]): ToolBlock =>
  ({ type: "tool_use", toolUseId: id, toolName, input, result }) as ToolBlock;
const item = (b: ToolBlock): GroupItem => ({ kind: "tool", msgId: "m", block: b });

const stopped = block("Bash", "s1", { command: "sleep 60" }, { content: "<error>Command was aborted before completion</error>", isError: true });
const fetchStopped = block("WebFetch", "s2", { url: "https://example.com" }, { content: "Request was aborted.", isError: true });
const failed = block("Bash", "f1", { command: "false" }, { content: "Exit code 1", isError: true });

describe("B358 (a) - a call stopped by Esc reads as stopped, not as an error", () => {
  it("the measured results are stops; a real failure is not", () => {
    expect(isStoppedByUser(stopped)).toBe(true);
    expect(isStoppedByUser(fetchStopped)).toBe(true);
    expect(isStoppedByUser(failed)).toBe(false);
    // the words inside a longer error are not a stop
    expect(isStoppedByUser(block("Bash", "x", { command: "x" }, { content: "fatal: Command was aborted before completion of the merge step 3", isError: true }))).toBe(false);
  });
  it("its stat says 'stopped', and the group counts no error", () => {
    expect(rowStat(stopped)).toEqual({ kind: "text", text: "stopped" });
    expect(buildGroupHeader([item(stopped)]).errors).toBe(0);
    expect(buildGroupHeader([item(stopped), item(failed)]).errors).toBe(1);
  });
});

// The night of 31.12: Claude Code 2.1.358 words a command stopped by Esc as a refusal and then corrects itself.
// The row said "Declined" of a command that had run for eight seconds, and the line under it "Declined by you".
describe("a call stopped while it ran, in 2.1.358's words", () => {
  const CORRECTED =
    "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed. Correction to the text above: this call was stopped while running, not refused before it ran. It may have run in part or in full, and its changes may have been written. No permission prompt was involved.";
  const cut = block("Bash", "s2", { command: "sleep 60" }, { content: CORRECTED, isError: true });

  it("is stopped, not declined", () => {
    expect(isStoppedByUser(cut)).toBe(true);
    expect(isDeclined(cut)).toBe(false);
  });

  it("a refusal without the correction is declined as before", () => {
    const no = block("Bash", "d2", { command: "x" }, { content: CORRECTED.split(" Correction")[0]!, isError: true });
    expect(isStoppedByUser(no)).toBe(false);
    expect(isDeclined(no)).toBe(true);
  });

  it("the line under it says interrupted, with Mizar's own 'Interrupt sent' row between them", () => {
    const m = (id: string, role: RenderedMessage["role"], contentBlocks: RenderedMessage["contentBlocks"]) => ({ id, role, contentBlocks, timestamp: 0, finalized: true }) as RenderedMessage;
    const list = [
      m("a", "assistant", [cut]),
      m("s", "system", [{ type: "system", text: INTERRUPT_PENDING_TEXT }]),
      m("u", "user", [{ type: "text", text: "[Request interrupted by user for tool use]" }]),
    ];
    expect(interruptRowKind(list, 2)).toBe("stopped");
    // a call refused before it ran (a second one of the same turn): the row still confirms the Esc
    const no = block("Bash", "d3", { command: "x" }, { content: CORRECTED.split(" Correction")[0]!, isError: true });
    expect(interruptRowKind([m("a", "assistant", [no]), ...list.slice(1)], 2)).toBe("stopped");
  });
});
