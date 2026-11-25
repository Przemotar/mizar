// B581 (review of B573 (f)): a backgrounded subagent's row read "in background" for good - its result
// stays the launch ack - also after the `<task-notification>` naming its call (by `<tool-use-id>`)
// reported it ended. The notification is the data contract; its `<status>` says how.
import { describe, expect, it } from "vitest";
import { rowStat, type ToolBlock } from "@/lib/conversation-new";
import type { RenderedMessage } from "@/lib/claude-session";
import { backgroundDispatchOutcomes } from "@/lib/subagent-list";

const ACK = [{ type: "text", text: "Async agent launched successfully.\nagentId: a0 (internal ID)\nThe agent is working in the background." }];
const agent: ToolBlock = {
  type: "tool_use",
  toolUseId: "tu_a",
  toolName: "Agent",
  input: { description: "Read README", subagent_type: "general-purpose", prompt: "..." },
  result: { content: ACK, isError: false, meta: { isAsync: true, status: "async_launched", agentId: "a0" } },
} as ToolBlock;
const msg = (role: "user" | "assistant", contentBlocks: unknown[]): RenderedMessage =>
  ({ id: `m-${role}-${contentBlocks.length}`, role, contentBlocks, timestamp: 0, finalized: true }) as unknown as RenderedMessage;
const note = (status: string | null, toolUseId = "tu_a") =>
  msg("user", [
    {
      type: "text",
      text: `<task-notification><task-id>a0</task-id><tool-use-id>${toolUseId}</tool-use-id>${status ? `<status>${status}</status>` : ""}<summary>Agent "Read README" finished</summary></task-notification>`,
    },
  ]);

describe("B581: a backgrounded subagent's row ends with its task notification", () => {
  it("B581: 'in background' until the notification for its call lands, then how it ended", () => {
    const stat = (messages: RenderedMessage[]) => rowStat(agent, backgroundDispatchOutcomes(messages).get(agent.toolUseId));
    const launched = msg("assistant", [agent]);
    expect(stat([launched])).toEqual({ kind: "text", text: "in background" });
    // A notification for ANOTHER call changes nothing.
    expect(stat([launched, note("completed", "tu_other")])).toEqual({ kind: "text", text: "in background" });
    expect(stat([launched, note("completed")])).toEqual({ kind: "text", text: "finished in background" });
    expect(stat([launched, note("failed")])).toEqual({ kind: "text", text: "failed in background" });
    expect(stat([launched, note("killed")])).toEqual({ kind: "text", text: "stopped in background" });
    // No status on record: the tag goes, no outcome is claimed.
    expect(stat([launched, note(null)])).toBeNull();
    // Review: a later status-less notice does not erase the outcome on record.
    expect(stat([launched, note("completed"), note(null)])).toEqual({ kind: "text", text: "finished in background" });
  });
});
