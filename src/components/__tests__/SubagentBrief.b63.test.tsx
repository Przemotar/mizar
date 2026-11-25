// @vitest-environment jsdom
//
// B63 (owner, 2026-10-05, screenshot): "why don't I see the prompt the subagent started with?" The
// viewer asks for the last 200 lines of the subagent's transcript, and the brief is line 1 - the
// reported subagent had 236 lines, so the "Task from the main session" card had nothing to lift.
// The backend now reads the brief from line 1 on its own (`brief`), and the viewer shows it whatever
// the window holds.
//
// FAILS BEFORE: the card was built only from the window's first message, so a window that starts
// mid-work drew no card.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import type { RenderedMessage } from "@/lib/claude-session";

const BRIEF = "You run a zero-base SUBTRACTION review of one agent's home and write verdicts.";

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({ data, itemContent, context }: { data?: unknown[]; itemContent?: (i: number, d: unknown, ctx: unknown) => unknown; context?: unknown }) => (
    <div data-testid="virtuoso-stub">
      {(data ?? []).map((d, i) => (
        <div key={i}>{itemContent?.(i, d, context) as React.ReactNode}</div>
      ))}
    </div>
  ),
}));

vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  // The 200-line window starts mid-work: no user turn in it at all.
  subagentTranscript: () =>
    Promise.resolve({
      messages: [{ role: "assistant", blocks: [{ kind: "text", text: "step 37 of the review" }], timestamp: "2026-10-05T10:00:01Z" }],
      path: "/x/agent-long.jsonl",
      model: "claude-fable-5-1",
      description: "zero-base subtraction pass",
      agent_type: "general-purpose",
      last_activity_ms: 1,
      brief: BRIEF,
    }),
  subagentObservability: () => Promise.resolve({ session_key: "subagent:long", events: [], context: null }),
}));

import { SubagentConversation, __resetSubagentCacheForTests, splitSubagentBrief } from "../claude/SubagentViewer";

beforeEach(() => {
  __resetSubagentCacheForTests();
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});
afterEach(cleanup);

const user = (text: string): RenderedMessage =>
  ({ id: "u", role: "user", timestamp: 1, finalized: true, contentBlocks: [{ type: "text", text }] }) as RenderedMessage;
const reply = (text: string): RenderedMessage =>
  ({ id: "a", role: "assistant", timestamp: 2, finalized: true, contentBlocks: [{ type: "text", text }] }) as RenderedMessage;

describe("B63 - the subagent's task is shown however long it has worked", () => {
  it("THE CASE: a window that starts mid-work still opens with the task card", async () => {
    render(<SubagentConversation target={{ parentSessionId: "s1", agentId: "long", title: "zero-base" }} />);
    const card = await screen.findByTestId("subagent-brief");
    expect(card.textContent).toContain("Task from the main session");
    expect(card.textContent).toContain("zero-base SUBTRACTION review");
    expect(await screen.findByText("step 37 of the review")).toBeTruthy();
  });

  it("line 1 still in the window is dropped from the list, so the task is not drawn twice", () => {
    const { brief, rest } = splitSubagentBrief([user(BRIEF), reply("ok")], BRIEF);
    expect(brief).toBe(BRIEF);
    expect(rest).toHaveLength(1);
  });

  it("a later plain user turn at the top of the window stays a message", () => {
    const later = user("Also check the tools folder.");
    const { brief, rest } = splitSubagentBrief([later, reply("ok")], BRIEF);
    expect(brief).toBe(BRIEF);
    expect(rest[0]).toBe(later);
  });

  it("an older backend without the field keeps the old rule", () => {
    expect(splitSubagentBrief([user("go"), reply("ok")]).brief).toBe("go");
    expect(splitSubagentBrief([reply("ok")], null).brief).toBeNull();
  });
});
