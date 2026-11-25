// @vitest-environment jsdom
//
// T1765 — the strip ITSELF, not only the rule: a worker woken after its report leaves the done
// group and comes back as a live row with the new card as its title.
//
// The owner's screenshot (s845 11:55): Claude Code's footer showed `ui-worker · Syntax-checking
// perf-profile-s845.mjs · 12m 8s · 372.2k tokens` while this strip showed "5 done" and no live row.
//
// FAILS BEFORE: the row rendered inside the collapsed done fold, titled with the new card - the
// worst of both readings.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, waitFor, screen } from "@testing-library/react";

const listSubagents = vi.fn();
const subagentUsage = vi.fn();
// The strip reads its disk rows through `subagent-view` and its live numbers through `tauri`.
vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listSubagents: (...a: unknown[]) => listSubagents(...a),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentUsage: (...a: unknown[]) => subagentUsage(...a),
}));
vi.mock("@/lib/subagent-window", () => ({ openSubagentWindow: vi.fn() }));

import { SubagentStrip } from "@/components/claude/SubagentStrip";
import type { RenderedMessage } from "@/lib/claude-session";

const T0 = Date.now() - 12 * 60_000; // the dispatch, twelve minutes ago
const AGENT = "ui-worker";
const CARD = "NEXT CARD - T1760: Debug usage & loading, the usage-audit instrument first.";

const dispatch: RenderedMessage = {
  id: "d1",
  role: "assistant",
  timestamp: T0,
  finalized: true,
  contentBlocks: [
    {
      type: "tool_use",
      toolName: "Agent",
      toolUseId: "toolu_dispatch",
      input: { description: "Card L16", run_in_background: true },
      result: { content: "Agent started in the background", isError: false },
    },
  ],
};
const notification: RenderedMessage = {
  id: "n1",
  role: "user",
  timestamp: T0 + 60_000,
  finalized: true,
  contentBlocks: [
    {
      type: "text",
      text:
        `<task-notification>\n<task-id>${AGENT}</task-id>\n<tool-use-id>toolu_dispatch</tool-use-id>\n` +
        `<status>completed</status>\n<summary>Agent "ui-worker" finished</summary>\n</task-notification>`,
    },
  ],
};
const wake: RenderedMessage = {
  id: "s1",
  role: "assistant",
  timestamp: T0 + 120_000,
  finalized: true,
  contentBlocks: [
    { type: "tool_use", toolName: "SendMessage", toolUseId: "toolu_send", input: { to: AGENT, message: CARD } },
  ],
};

beforeEach(() => {
  listSubagents.mockResolvedValue([
    {
      agent_id: AGENT,
      tool_use_id: "toolu_dispatch",
      description: "Card L16",
      agent_type: "ui-worker",
      working_dir: "/repo",
      first_activity_ms: T0,
      last_activity_ms: Date.now() - 2_000,
      last_line: "Syntax-checking perf-profile-s845.mjs",
      model: "claude-opus-5",
    },
  ]);
  subagentUsage.mockResolvedValue({
    context_tokens: 372_200,
    last_activity_ms: Date.now() - 2_000,
    last_action: "Syntax-checking perf-profile-s845.mjs",
    tool_calls: 41,
    model: "claude-opus-5",
    effort: "high",
  });
});
afterEach(cleanup);

describe("the strip after a wake (T1765)", () => {
  it("THE CASE: the reported worker is a LIVE row again, titled with the card it was woken with", async () => {
    render(<SubagentStrip messages={[dispatch, notification, wake]} sessionId="sess-1" />);
    await waitFor(() => expect(listSubagents).toHaveBeenCalled());
    // The header counts it as running, not as done.
    await waitFor(() => expect(document.body.textContent).toContain("1 running"));
    expect(document.body.textContent).not.toContain("1 finished");
    // The row carries the new card and what the worker is doing right now.
    await waitFor(() => expect(document.body.textContent).toContain("Syntax-checking perf-profile-s845.mjs"));
    // The row's own tooltip carries the card and says on what evidence the row is live again.
    const row = [...document.querySelectorAll("li[title]")].find((el) =>
      (el.getAttribute("title") ?? "").includes("Woken by a message after its report"),
    );
    expect(row, "no row claims a wake").toBeTruthy();
    expect(row!.getAttribute("title")).toContain(CARD);
  });

  it("with no wake it stays where it was: reported = finished, folded", async () => {
    // Its transcript went quiet BEFORE the report, so neither signal claims liveness.
    const quiet = { last_activity_ms: T0 + 30_000 };
    listSubagents.mockResolvedValue([
      {
        agent_id: AGENT,
        tool_use_id: "toolu_dispatch",
        description: "Card L16",
        agent_type: "ui-worker",
        working_dir: "/repo",
        first_activity_ms: T0,
        last_line: "done",
        model: "claude-opus-5",
        ...quiet,
      },
    ]);
    subagentUsage.mockResolvedValue({ context_tokens: 372_200, tool_calls: 41, model: "claude-opus-5", ...quiet });
    render(<SubagentStrip messages={[dispatch, notification]} sessionId="sess-1" />);
    await waitFor(() => expect(listSubagents).toHaveBeenCalled());
    // The whole strip collapses to its one done line when nothing is running (s836 point K).
    await waitFor(() => expect(document.body.textContent).toContain("1 done"));
    // B585 (24b): a zero running count is not shown (T1829 named it "0 running"), and no live dot.
    expect(screen.queryByTestId("subagents-count-running")).toBeNull();
    expect(document.querySelector(".lc-dot--working")).toBeNull();
    expect(document.body.innerHTML).not.toContain("Woken by a message");
  });
});
