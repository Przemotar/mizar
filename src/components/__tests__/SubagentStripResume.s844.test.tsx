// @vitest-environment jsdom
//
// L12 points 1 + 2 — the strip the owner photographed twice (s844 20:10 and 20:35):
// `Opus 5 ? inh` on both worker rows, titled with the description they were SPAWNED with, nine
// minutes into a run they had long moved past.
//
// FAILS BEFORE: the row rendered `{paneEffort ?? "?"} inh` and `{s.title}` unconditionally, so a
// resumed pane (which has no effort override by design - `tabsStore` s811) could only print `?`,
// and the title could only be the spawn description.
//
// The messages below carry the shapes measured on this run's own transcript (CC 2.1.273): an
// `Agent` dispatch answered with "Async agent launched successfully", and `SendMessage` cards
// addressed to the agent id from the dispatch result.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import type { RenderedMessage } from "@/lib/claude-session";

vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listSubagents: async () => [],
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentUsage: async () => null,
}));

import { SubagentStrip } from "@/components/claude/SubagentStrip";

const DISPATCH: RenderedMessage = {
  id: "m1",
  role: "assistant",
  timestamp: Date.now() - 540_000, // his screenshot: nine minutes in
  finalized: true,
  contentBlocks: [
    {
      type: "tool_use",
      toolUseId: "toolu_01AAA",
      toolName: "Agent",
      input: { subagent_type: "run-worker", description: "Card I8 rules radar", model: "opus" },
      result: { content: "Async agent launched successfully", isError: false },
    },
  ],
};

const CARD: RenderedMessage = {
  id: "m2",
  role: "assistant",
  timestamp: Date.now() - 120_000,
  finalized: true,
  contentBlocks: [
    {
      type: "tool_use",
      toolUseId: "toolu_01BBB",
      toolName: "SendMessage",
      input: { to: "ae7f385bc4ff922b5", message: "NEXT CARD - E18 (same worktree)\nbody" },
    } as RenderedMessage["contentBlocks"][number],
  ],
};

const RESTORED_AGENT = {
  agent_id: "ae7f385bc4ff922b5",
  tool_use_id: "toolu_01AAA",
  agent_type: "run-worker",
  description: "Card I8 rules radar",
  model: "opus",
  latest_card: null,
};

afterEach(cleanup);
beforeEach(() => {
  /* nothing global to reset - the strip's sources are mocked per test */
});

describe("the subagent strip on a RESUMED pane", () => {
  it("THE SCREENSHOT: the effort column never reads `? inh` again", async () => {
    render(
      <SubagentStrip
        messages={[DISPATCH]}
        sessionId="s1"
        paneEffort="medium"
        paneEffortSource="resumed-transcript"
      />,
    );
    // T1784: one panel, so this is the panel's own effort column - the letter in the row
    // (s837 point 8) and the whole sentence, with its source, in the row's tooltip.
    const cell = await screen.findByTestId("panel-agent-effort");
    expect(cell.textContent).toContain("med");
    const row = screen.getByTestId("panel-agent-row");
    expect(row.textContent).not.toContain("? inh");
    expect(row.getAttribute("title")).toContain("Reasoning effort medium");
    expect(row.getAttribute("title")).toContain("resumed session's own transcript");
  });

  it("with no effort anywhere it says the word, not a question mark", async () => {
    render(<SubagentStrip messages={[DISPATCH]} sessionId="s1" />);
    const row = await screen.findByTestId("panel-agent-row");
    // No letter at all rather than a guessed one, and the tooltip says why in words.
    expect(screen.queryByTestId("panel-agent-effort")).toBeNull();
    expect(row.textContent).not.toContain("?");
    expect(row.getAttribute("title")).toContain("No source reported an effort");
  });

  it("THE THIRD ODDITY: the row is titled with the LATEST CARD, not the spawn description", async () => {
    render(
      <SubagentStrip
        messages={[DISPATCH, CARD]}
        sessionId="s1"
        paneEffort="medium"
        paneEffortSource="resumed-transcript"
        restoredAgents={[RESTORED_AGENT]}
      />,
    );
    // T1784: the title lives in the row's tooltip (s836 point Q), not in a cell.
    const row = await screen.findByTestId("panel-agent-row");
    await waitFor(() =>
      expect(row.getAttribute("title")).toContain("NEXT CARD - E18 (same worktree)"),
    );
    expect(row.getAttribute("title")).not.toContain("Card I8 rules radar");
  });

  it("a card sent BEFORE the resume boundary titles the row too (restored source)", async () => {
    render(
      <SubagentStrip
        messages={[DISPATCH]}
        sessionId="s1"
        restoredAgents={[{ ...RESTORED_AGENT, latest_card: "NEXT CARD - E17 (pre-resume)" }]}
      />,
    );
    const row = await screen.findByTestId("panel-agent-row");
    await waitFor(() =>
      expect(row.getAttribute("title")).toContain("NEXT CARD - E17 (pre-resume)"),
    );
  });

  it("until a card is sent, the spawn description stands - nothing is invented", async () => {
    render(<SubagentStrip messages={[DISPATCH]} sessionId="s1" restoredAgents={[RESTORED_AGENT]} />);
    const row = await screen.findByTestId("panel-agent-row");
    expect(row.getAttribute("title")).toContain("Card I8 rules radar");
  });
});
