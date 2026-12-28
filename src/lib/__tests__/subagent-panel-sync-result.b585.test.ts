// B585 (4), QA5 C05: a synchronous web-fetch dispatch finished (its tool_result landed, the reply
// followed, Claude Code drew "✻ Sautéed for 9s · done" and no agent rows), but its subagent file had
// been written seconds before and no `<task-notification>` exists for a synchronous agent: the tray
// said "1 running ◌ web-fetch", the header "subagent 0:02", the sidebar "1 subagent".
import { describe, expect, it } from "vitest";
import { dotIsRunning } from "@/lib/subagent-row";
import { closedDispatchReports, panelDot, rowElapsedMs } from "@/lib/subagent-panel";
import { finishedAgentReports, mergeAgentReports } from "@/lib/subagent-list";
import type { RenderedMessage } from "@/lib/claude-session";
import type { SubagentEntry } from "@/lib/subagent-view";

const t0 = 1_800_000_000_000;
const dispatch = (result?: { content: string | unknown[]; isError?: boolean }): RenderedMessage => ({
  id: "a1",
  role: "assistant",
  timestamp: t0,
  finalized: true,
  contentBlocks: [
    {
      type: "tool_use",
      toolUseId: "toolu_fetch",
      toolName: "Agent",
      input: { subagent_type: "web-fetch", description: "Fetch example.com page title", prompt: "…" },
      result: result ? { content: result.content, isError: result.isError ?? false } : undefined,
    },
  ],
});
const reply: RenderedMessage = {
  id: "a2",
  role: "assistant",
  timestamp: t0 + 6_000,
  finalized: true,
  contentBlocks: [{ type: "text", text: 'The page title for https://example.com is "Example Domain."' }],
};
// the subagent file Claude Code wrote, last written just before the result
const file: SubagentEntry = {
  agent_id: "agent-a7f3",
  tool_use_id: "toolu_fetch",
  agent_type: "web-fetch",
  description: "Fetch example.com page title",
  model: null,
  spawn_depth: 0,
  last_activity_ms: t0 + 5_000,
  first_activity_ms: t0 + 500,
  has_transcript: true,
  last_line: "WebFetch",
  stopped_by_user: false,
};
const now = t0 + 11_000; // 99-end: the tray's clock read 0:11
const reportsOf = (messages: RenderedMessage[]) =>
  mergeAgentReports(closedDispatchReports(messages, [file]), finishedAgentReports(messages));

describe("B585 (4) a synchronous dispatch ends with its result", () => {
  it("the result closes the row: nothing running after the turn", () => {
    const messages = [
      dispatch({ content: [{ type: "text", text: 'Received 78 bytes. Title: "Example Domain"' }] }),
      reply,
    ];
    expect(panelDot(file, { reports: reportsOf(messages), now })).toBe("finished");
  });

  it("while the call is open the row still runs", () => {
    expect(dotIsRunning(panelDot(file, { reports: reportsOf([dispatch()]), now }))).toBe(true);
  });

  it("a background launch ack is not an end (its notification decides)", () => {
    const ack = dispatch({ content: [{ type: "text", text: "Async agent launched successfully.\nagentId: agent-a7f3" }] });
    expect(dotIsRunning(panelDot(file, { reports: reportsOf([ack]), now }))).toBe(true);
  });
});

describe("B585 review (5) a background launch known by its result's fields", () => {
  it("isAsync / async_launched with a text that is no ack still leaves the row running", () => {
    for (const meta of [{ isAsync: true }, { status: "async_launched" }]) {
      const m = dispatch({ content: "Agent started in the background." });
      const b = m.contentBlocks[0] as Extract<RenderedMessage["contentBlocks"][number], { type: "tool_use" }>;
      b.result!.meta = meta;
      expect(dotIsRunning(panelDot(file, { reports: reportsOf([m]), now }))).toBe(true);
    }
  });
});

describe("B585 review (1) the closed row's clock runs to the result, not to the dispatch", () => {
  const clockOf = (messages: RenderedMessage[]) => {
    const report = reportsOf(messages).get(file.agent_id)!;
    return rowElapsedMs({ wakeSinceMs: null, reportAtMs: report.atMs, stale: false, firstActivityMs: file.first_activity_ms ?? null, lastActivityMs: file.last_activity_ms ?? null, now });
  };
  it("the result's own time stops the clock (5.5 s from the first write)", () => {
    const withTime = dispatch({ content: "Title: Example Domain" });
    const b = withTime.contentBlocks[0] as Extract<RenderedMessage["contentBlocks"][number], { type: "tool_use" }>;
    b.result!.atMs = t0 + 6_000;
    expect(clockOf([withTime, reply])).toBe(5_500);
  });
  it("no time on the result: the agent's last write stops it, never a negative clock", () => {
    expect(clockOf([dispatch({ content: "Title: Example Domain" }), reply])).toBe(4_500);
  });
});
