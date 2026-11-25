// B376: a Stop hook's block drew "Stop blocked this tool call: [object Object]". For Stop, Claude
// Code nests the reason one level down (measured in a transcript, 2026-10-23), and a Stop block
// refuses no tool call: it keeps the turn going.

import { describe, it, expect, vi } from "vitest";
import { handleAttachmentEvent, hookReason } from "@/components/stream-view/handle-system-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";

const run = (attachment: Record<string, unknown>) => {
  const appendSystemMsg = vi.fn();
  handleAttachmentEvent({ appendSystemMsg } as unknown as StreamEventContext, { type: "attachment", attachment } as never);
  return appendSystemMsg.mock.calls.map((c) => c[0] as string);
};

describe("B376: a hook's block shows its reason", () => {
  it("a Stop block: the nested reason, worded as the turn kept going", () => {
    const lines = run({
      type: "hook_blocking_error",
      hookName: "Stop",
      hookEvent: "Stop",
      toolUseID: "u1",
      blockingError: { blockingError: "Run: 0 of 2 worker slots are working", command: "python3 /opt/hooks/stop-guard.py" },
    });
    expect(lines).toEqual(["⛔ Stop hook kept the turn going: Run: 0 of 2 worker slots are working"]);
    expect(lines[0]).not.toContain("[object Object]");
  });

  it("a PreToolUse block with a plain string keeps its wording", () => {
    const lines = run({ type: "hook_blocking_error", hookName: "PreToolUse:Bash", blockingError: "no rm here" });
    expect(lines).toEqual(["⛔ PreToolUse:Bash blocked this tool call: no rm here"]);
  });

  it("an unknown object shape draws no '[object Object]'", () => {
    expect(hookReason({ odd: 1 })).toBe("");
    expect(run({ type: "hook_non_blocking_error", hookName: "Stop", error: { odd: 1 } })).toEqual(["⚠ Stop reported an error"]);
  });
});
