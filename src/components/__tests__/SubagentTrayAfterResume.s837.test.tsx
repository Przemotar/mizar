// @vitest-environment jsdom
//
// s837 cluster addendum (measured on the owner's binary at 08:34): after `--resume` the tray showed
// ONE row — a worker that had finished 94 minutes earlier, its clock still running and its tokens
// frozen — while the worker dispatched after the resume competed with it for the same tray.
//
// The cause is the replay window again: a live row is a dispatch with no visible result, and the
// notification that closed these dispatches sits in the part of the history the pane never renders.
// The restored set of closed dispatches (from the full-history scan) is what tells them apart.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentUsage: vi.fn().mockResolvedValue(null),
  listSubagents: vi.fn().mockResolvedValue([]),
}));

import { SubagentStrip } from "@/components/claude/SubagentStrip";
import type { RenderedMessage } from "@/lib/claude-session";

function dispatch(toolUseId: string, title: string, at: number): RenderedMessage {
  return {
    id: `msg-${toolUseId}`,
    role: "assistant",
    timestamp: at,
    finalized: true,
    contentBlocks: [
      {
        type: "tool_use",
        toolUseId,
        toolName: "Agent",
        input: { description: title, subagent_type: "general-purpose" },
      },
    ],
  } as unknown as RenderedMessage;
}

const STALE = "toolu_before_resume";
const FRESH = "toolu_after_resume";

const messages = [
  dispatch(STALE, "worker before the resume", Date.now() - 94 * 60_000),
  dispatch(FRESH, "worker after the resume", Date.now() - 5_000),
];

afterEach(cleanup);

/** T1784: the task description lives in the row's TOOLTIP (s836 point Q), not in its cells. */
function rowTitles(): string {
  return screen
    .getAllByTestId("panel-agent-row")
    .map((r) => r.getAttribute("title") ?? "")
    .join(" | ");
}

describe("subagent tray after a resume (s837)", () => {
  it("without the restored history both dispatches look live — the defect", () => {
    render(<SubagentStrip messages={messages} sessionId="sess-1" />);
    expect(rowTitles()).toContain("worker before the resume");
    expect(rowTitles()).toContain("worker after the resume");
  });

  it("a dispatch the history reports as closed leaves the tray; the new one stays", () => {
    render(
      <SubagentStrip
        messages={messages}
        sessionId="sess-1"
        restoredClosedDispatches={new Set([STALE])}
      />,
    );
    expect(rowTitles()).not.toContain("worker before the resume");
    expect(rowTitles()).toContain("worker after the resume");
  });
});
