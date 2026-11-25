// B573 (f) (QA C32, Claude Code 2.1.329): the call asked for a foreground subagent; Claude Code
// moved it to the background ("Backgrounded agent" on its screen) and the result was the launch ack
// (`isAsync: true`, "Async agent launched successfully ..."). The row said only "Started subagent".
import { describe, expect, it } from "vitest";
import { rowStat, type ToolBlock } from "@/lib/conversation-new";

const ACK = [{ type: "text", text: "Async agent launched successfully. (This tool result is internal metadata.)\nagentId: a0 (internal ID)\nThe agent is working in the background." }];
const agent = (result?: ToolBlock["result"]): ToolBlock =>
  ({ type: "tool_use", toolUseId: "tu_a", toolName: "Agent", input: { description: "Read README and run sleep 20", subagent_type: "general-purpose", prompt: "..." }, result }) as ToolBlock;

describe("B573 (f): a backgrounded subagent's row says it runs in the background", () => {
  it("the launch ack (by its fields or its text) reads 'in background'; an answer does not", () => {
    expect(rowStat(agent({ content: ACK, isError: false, meta: { isAsync: true, status: "async_launched", agentId: "a0" } }))).toEqual({ kind: "text", text: "in background" });
    expect(rowStat(agent({ content: ACK, isError: false }))).toEqual({ kind: "text", text: "in background" });
    expect(rowStat(agent({ content: "# QA project", isError: false }))).toBeNull();
    expect(rowStat(agent())).toBeNull();
  });
});
