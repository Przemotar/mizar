// B358 (a) (from the B324 builder): a command stopped by Esc while it ran read "Ran sleep 60 error"
// and its group "Ran a command · 1 error" - he stopped it, it did not fail. MEASURED in real
// transcripts (Claude Code 2.1.3xx): a stopped command's result is
// "<error>Command was aborted before completion</error>" (is_error), another tool's
// "Request was aborted."; the "[Request interrupted by user for tool use]" text is the row after.
// FAILS BEFORE: rowStat said exit / error, the header counted 1 error; isStoppedByUser did not exist.
import { describe, it, expect } from "vitest";
import { buildGroupHeader, isStoppedByUser, rowStat, type ToolBlock } from "@/lib/conversation-new";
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
