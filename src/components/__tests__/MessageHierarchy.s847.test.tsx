// @vitest-environment jsdom
//
// T1780 (owner s847): an action block is a run of tool calls; a thinking block ends it. B168 (owner
// 2026-10-13): the readability variants and the "actions + thinking" grouping toggle are gone.

import { describe, it, expect, afterEach } from "vitest";
import { cleanup } from "@testing-library/react";
import type { RenderedMessage } from "@/lib/claude-session";
import { groupActions } from "@/lib/action-grouping";

afterEach(cleanup);

/** One turn: prose, two tool calls, a thinking block, two more tool calls, prose. */
function turn(): RenderedMessage[] {
  return [
    {
      id: "m1",
      role: "assistant",
      timestamp: 1,
      finalized: true,
      contentBlocks: [
        { type: "text", text: "First, the plan." },
        {
          type: "tool_use",
          toolUseId: "t1",
          toolName: "Bash",
          input: { command: "ls" },
          result: { content: "ok", isError: false },
        },
        {
          type: "tool_use",
          toolUseId: "t2",
          toolName: "Read",
          input: { file_path: "a.ts" },
          result: { content: "ok", isError: false },
        },
        { type: "thinking", thinking: "weighing the options" },
        {
          type: "tool_use",
          toolUseId: "t3",
          toolName: "Edit",
          input: { file_path: "a.ts" },
          result: { content: "ok", isError: false },
        },
        { type: "text", text: "Done — here is the answer." },
      ],
    } as unknown as RenderedMessage,
  ];
}

describe("T1780 — an action block", () => {
  it("thinking ends the run, so it stands on its own", () => {
    const units = groupActions(turn());
    const kinds = units.map((u) => u.kind);
    // prose · group(t1,t2) · thinking · group(t3) · prose
    expect(kinds).toEqual(["block", "group", "block", "group", "block"]);
    const thinking = units[2];
    expect(thinking.kind === "block" && thinking.block.type).toBe("thinking");
  });
});
