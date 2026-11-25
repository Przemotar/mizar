// @vitest-environment jsdom
//
// s835 (owner decision) — both strip rows say WHAT the agent is doing, and the fragment comes ONLY
// from the child transcript: the newest tool call and its primary target. Explicitly NOT from git,
// a branch or any harness convention — the launcher is a generic wrapper over Claude Code and may
// assume none of those exist (build rule 11).

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import type { RenderedMessage } from "@/lib/claude-session";
import type { SubagentEntry } from "@/lib/subagent-view";

const entries = vi.fn(async (): Promise<SubagentEntry[]> => []);
const usage = vi.fn(async () => null as unknown);

vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listSubagents: () => entries(),
  subagentTranscript: async () => ({ messages: [], path: "/x", model: null, description: null, agent_type: null, last_activity_ms: null }),
}));
vi.mock("@/lib/subagent-window", () => ({ openSubagentWindow: async () => "w" }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ptySendKeys: async () => {},
  subagentUsage: () => usage(),
}));

import { SubagentStrip } from "@/components/claude/SubagentStrip";

const USAGE = {
  child_session_id: "run01",
  input_tokens: 1000,
  output_tokens: 250,
  cache_read_tokens: 900,
  cache_creation_tokens: 50,
  // s836 point 7 / F4: the tray prints the CONTEXT level (last usage), not the run total.
  context_tokens: 1950,
  // s836 point 10: a finished row says "report · N tools".
  tool_calls: 3,
  model: "claude-opus-5",
  last_activity_ms: Date.now(),
  agent_type: "general-purpose",
  spawn_depth: 1,
  child_count: 0,
  last_action: "Edit PtyDebugWindow.tsx",
};

const ENTRY: SubagentEntry = {
  agent_id: "run01",
  tool_use_id: "toolu_RUN",
  agent_type: "general-purpose",
  description: "Launcher fix batch s835 worker",
  model: "opus",
  spawn_depth: 1,
  last_activity_ms: Date.now() - 5_000,
  first_activity_ms: Date.now() - 7 * 60_000,
  has_transcript: true,
  last_line: "Bash",
  stopped_by_user: false,
};

/** A LIVE dispatch: background, acknowledged, no notification yet. */
function liveDispatch(): RenderedMessage[] {
  return [
    {
      id: "m1",
      role: "assistant",
      timestamp: Date.now() - 60_000,
      finalized: true,
      contentBlocks: [
        {
          type: "tool_use",
          toolUseId: "toolu_RUN",
          toolName: "Agent",
          input: { description: "Launcher fix batch s835 worker", run_in_background: true },
          result: { content: "Async agent launched successfully.", isError: false },
        },
      ],
    },
  ];
}

beforeEach(() => {
  entries.mockResolvedValue([ENTRY]);
  usage.mockResolvedValue(USAGE);
});
afterEach(cleanup);

describe("the strip says what the agent is doing", () => {
  // T1784: a live dispatch no longer gets a row of its own - it is the SAME row as the file on
  // disk (matched on the tool_use id), so the action reads the same before and after the report.
  it("LIVE dispatch: one row, carrying the newest tool call with its target", async () => {
    render(<SubagentStrip messages={liveDispatch()} sessionId="s1" />);
    await waitFor(() => expect(screen.getAllByTestId("panel-agent-row")).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByTestId("panel-agent-activity").textContent).toBe("Edit PtyDebugWindow.tsx"),
    );
  });

  // s836 point 10 (owner, variant A): columns, not prose. The row carries the last tool call, the
  // model FAMILY, an elapsed clock to the second and a bare token figure - and nothing else.
  it("DISK row: activity column, model family, bare tokens", async () => {
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    await waitFor(() => expect(screen.getByTestId("subagents-panel")).toBeTruthy());
    await waitFor(() =>
      expect(screen.getByTestId("panel-agent-activity").textContent).toBe("Edit PtyDebugWindow.tsx"),
    );
    // s836 point G (owner): family AND generation; the FULL id (with date / [1m]) is the tooltip's.
    expect(screen.getByTestId("panel-agent-model").textContent).toBe("Opus 5");
    // s836 point Q: the full id moved into the ROW tooltip with the rest of the detail.
    expect(screen.getByTestId("panel-agent-row").title).toContain("claude-opus-5");
    // Bare figure - the word "tok" is gone.
    expect(screen.getByTestId("panel-agent-tokens").textContent).toBe("1.9k"); // 1950 tokens
  });

  it("DISK row: an elapsed CLOCK to the second, and none of the three old phrasings", async () => {
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    const strip = await screen.findByTestId("subagents-panel");
    await waitFor(() => expect(screen.getByTestId("panel-agent-elapsed").textContent).toMatch(/^\d+:\d{2}$/));
    expect(strip.textContent).not.toContain("started");
    expect(strip.textContent).not.toContain("last write");
    expect(strip.textContent).not.toContain("writing");
    expect(strip.textContent).not.toContain("tok ");
  });

  it("DISK row: the status DOT carries the liveness, pulsing only while it is writing", async () => {
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    await waitFor(() => expect(screen.getByTestId("panel-agent-dot")).toBeTruthy());
    const dot = screen.getByTestId("panel-agent-dot");
    expect(dot.getAttribute("data-dot")).toBe("working"); // USAGE.last_activity_ms = now
    expect(dot.className).toContain("lc-dot-pulse");
    expect(dot.textContent).toBe("◌");
  });

  // s835 (owner): the disk strip listed every agent the session ever dispatched with the same
  // "quiet · Nm" look, so a finished worker and a stuck one read alike — and three done ones
  // crowded out the one still running. The parent transcript knows: a task-notification carrying
  // <task-id>agent-id</task-id> and <status>.
  it("finished agents are marked from their report and FOLDED; live rows keep the top", async () => {
    const running: SubagentEntry = { ...ENTRY, agent_id: "run01", tool_use_id: "toolu_RUN", description: "still running" };
    const ok: SubagentEntry = { ...ENTRY, agent_id: "done01", tool_use_id: "toolu_A", description: "finished one" };
    const bad: SubagentEntry = { ...ENTRY, agent_id: "done02", tool_use_id: "toolu_B", description: "failed one" };
    entries.mockResolvedValue([running, ok, bad]);

    const notification = (agentId: string, status: string): RenderedMessage => ({
      id: `n-${agentId}`,
      role: "user",
      timestamp: Date.now() - 4 * 60_000,
      finalized: true,
      contentBlocks: [
        {
          type: "text",
          text: `<task-notification><task-id>${agentId}</task-id><tool-use-id>toolu_x</tool-use-id><status>${status}</status><summary>Agent finished</summary></task-notification>`,
        },
      ],
    });

    render(<SubagentStrip messages={[notification("done01", "completed"), notification("done02", "failed")]} sessionId="s1" />);
    const strip = await screen.findByTestId("subagents-panel");

    // s836 point Q: the row names the KIND; the description ("still running") is in the row's
    // tooltip now, so that is where this assertion reads it.
    await waitFor(() =>
      expect(
        screen.getAllByTestId("panel-agent-row").some((r) =>
          (r.getAttribute("title") ?? "").includes("still running"),
        ),
      ).toBe(true),
    );
    // folded: the two finished ones are behind one line, not in the list
    expect(
      screen.getAllByTestId("panel-agent-row").some((r) =>
        (r.getAttribute("title") ?? "").includes("finished one"),
      ),
    ).toBe(false);
    const fold = screen.getByTestId("panel-agents-finished-fold");
    // s836 point K: the fold holds EVERY row that is not running - one "done" line, with the
    // per-group counts in its tooltip (a failed report belongs to the stopped group).
    expect(fold.textContent).toContain("2 done");
    expect(fold.getAttribute("title")).toBe("1 finished \u00b7 1 stopped");

    fold.click();
    await waitFor(() =>
      expect(
        screen.getAllByTestId("panel-agent-row").some((r) =>
          (r.getAttribute("title") ?? "").includes("finished one"),
        ),
      ).toBe(true),
    );
    // s836 point 10: the state is the DOT, and a finished row shows the size of the run.
    const dots = screen.getAllByTestId("panel-agent-dot").map((d) => d.getAttribute("data-dot"));
    expect(dots).toContain("finished");
    expect(dots).toContain("failed");
    expect(strip.textContent).toContain("report ·");
  });

  it("no usage yet: the row falls back to the transcript's last line, never to a blank", async () => {
    usage.mockResolvedValue(null);
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    const _strip = await screen.findByTestId("subagents-panel");
    await waitFor(() => expect(screen.getByTestId("panel-agent-activity").textContent).toBe("Bash"));
    // No usage yet, so the model falls back to the sidecar's spawn alias — which is what the
    // dispatch asked for, not a guess. (Only a dispatch that named none renders "inherited".)
    expect(screen.getByTestId("panel-agent-model").textContent).toBe("Opus");
    // and no token figure is invented: the column is empty, not a zero
    expect(screen.getByTestId("panel-agent-tokens").textContent).toBe("")
  });
});
