// @vitest-environment jsdom
//
// s836 point K - the tray folds once nothing is running.
//
// The owner's tray showed four rows of "stopped / unknown" and a header he had to decode. With the
// completion state read from the parent transcript, four dead rows carry no information a line
// cannot: at 0 running the whole tray IS one line ("N done"), and opening it shows the three
// groups under their own labels. With work running, the live rows keep the top and everything else
// folds under them.

import { useSubagentPanelStore } from "@/stores/subagentPanelStore";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent, within } from "@testing-library/react";
import type { SubagentEntry } from "@/lib/subagent-view";
import type { RenderedMessage } from "@/lib/claude-session";

const entries = vi.fn();
const usageFor = vi.fn();
vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listSubagents: () => entries(),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentUsage: (_s: string, toolUseId: string) => usageFor(toolUseId),
}));

import { SubagentStrip } from "@/components/claude/SubagentStrip";

const NOW = Date.now();
const HOUR = 3_600_000;

/** Four dispatched agents: two reported completed, one stopped, one never reported. */
const AGENTS = ["aaaa1111aaaa1111a", "bbbb2222bbbb2222b", "cccc3333cccc3333c", "dddd4444dddd4444d"];

const entry = (id: string, lastWriteMs: number): SubagentEntry => ({
  agent_id: id,
  tool_use_id: `toolu_${id}`,
  agent_type: "general-purpose",
  description: `worker ${id.slice(0, 4)}`,
  model: "claude-opus-5",
  spawn_depth: 1,
  last_activity_ms: lastWriteMs,
  first_activity_ms: lastWriteMs - 600_000,
  has_transcript: true,
  last_line: "Bash",
  stopped_by_user: false,
  working_dir: "/tmp/worktree",
});

function notification(taskIds: string[], status: string, summary: string): RenderedMessage {
  const ids = taskIds.map((t) => `<task-id>${t}</task-id>`).join("");
  return {
    id: `n-${taskIds[0]}`,
    role: "user",
    contentBlocks: [
      {
        type: "text",
        text: `<task-notification>${ids}<status>${status}</status><summary>${summary}</summary></task-notification>`,
      },
    ],
    timestamp: NOW - HOUR,
    finalized: true,
  } as unknown as RenderedMessage;
}

const MESSAGES = [
  notification(["aaaa1111aaaa1111a"], "completed", 'Agent "worker aaaa" finished'),
  notification(["bbbb2222bbbb2222b"], "completed", 'Agent "worker bbbb" finished'),
  notification(
    ["cccc3333cccc3333c"],
    "stopped",
    "1 background agent didn't finish before the previous session ended.",
  ),
];

function mockUsage(liveId: string | null) {
  usageFor.mockImplementation((toolUseId: string) =>
    Promise.resolve({
      child_session_id: "c",
      input_tokens: 1,
      output_tokens: 1,
      cache_read_tokens: 0,
      cache_creation_tokens: 0,
      context_tokens: 1000,
      model: "claude-opus-5",
      effort: "high",
      // Only the live agent has written recently; the rest went silent four hours ago.
      last_activity_ms: toolUseId === `toolu_${liveId}` ? Date.now() - 2_000 : Date.now() - 4 * HOUR,
      agent_type: "general-purpose",
      spawn_depth: 1,
      child_count: 0,
      last_action: "Bash pnpm vitest run",
      tool_calls: 3,
    }),
  );
}

beforeEach(() => {
  // B127: these pin the open panel's own rules, so the pane starts opened by hand (an untouched
  // pane folds itself while nothing runs - tested on its own below).
  useSubagentPanelStore.setState({ collapsedBySession: { s1: false, s2: false } });
  entries.mockResolvedValue(AGENTS.map((id) => entry(id, NOW - 4 * HOUR)));
});
afterEach(cleanup);

describe("0 running: the tray is one line", () => {
  beforeEach(() => mockUsage(null));

  it("THE CASE: four dead rows become `4 done`", async () => {
    render(<SubagentStrip messages={MESSAGES} sessionId="s1" />);
    const tray = await screen.findByTestId("subagents-panel");
    await waitFor(() =>
      expect(screen.getByTestId("panel-agents-finished-fold").textContent).toContain("4 done"),
    );
    expect(tray.getAttribute("data-collapsed")).toBe("true");
    expect(screen.queryByTestId("panel-agents-header")).toBeNull();
    expect(screen.queryAllByTestId("panel-agent-row")).toHaveLength(0);
  });

  // B127 (owner 2026-10-12: "the extra info at the bottom takes too much vertical space"; the maintainer's pick
  // "Row"). FAILS BEFORE: with nothing running the panel stayed open.
  it("B127: an untouched pane with nothing running folds the panel to its one line; Show opens it", async () => {
    useSubagentPanelStore.setState({ collapsedBySession: {} });
    render(<SubagentStrip messages={MESSAGES} sessionId="s1" />);
    const folded = await screen.findByTestId("subagent-strip-collapsed");
    expect(screen.queryByTestId("subagents-panel")).toBeNull();
    fireEvent.click(within(folded).getByText(/Show/));
    await screen.findByTestId("subagents-panel");
  });

  // B226 (owner pick A, 2026-10-18): no row of its own for the done list - the "N done" chip opens it.
  it("B226: the done chip is the list's toggle and there is no List row", async () => {
    render(<SubagentStrip messages={MESSAGES} sessionId="s1" />);
    const chip = await screen.findByTestId("panel-agents-finished-fold");
    expect(chip.querySelector("[data-testid='subagents-count-done']")).not.toBeNull();
    expect(screen.queryByText(/List \d+ done/)).toBeNull();
    expect(chip.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(chip);
    await waitFor(() => expect(chip.getAttribute("aria-expanded")).toBe("true"));
  });

  it("the counts per group are readable without opening it", async () => {
    render(<SubagentStrip messages={MESSAGES} sessionId="s1" />);
    await waitFor(() =>
      expect(screen.getByTestId("panel-agents-finished-fold").getAttribute("title")).toBe(
        "2 finished · 1 stopped · 1 unknown",
      ),
    );
  });

  it("opening it shows the three groups, labelled", async () => {
    render(<SubagentStrip messages={MESSAGES} sessionId="s1" />);
    await waitFor(() => screen.getByTestId("panel-agents-finished-fold"));
    fireEvent.click(screen.getByTestId("panel-agents-finished-fold"));
    await waitFor(() => expect(screen.getAllByTestId("panel-agent-row")).toHaveLength(4));
    expect(screen.getByTestId("panel-agents-group-finished").textContent).toContain("finished");
    expect(screen.getByTestId("panel-agents-group-stopped").textContent).toContain("stopped");
    expect(screen.getByTestId("panel-agents-group-unknown").textContent).toContain("unknown");
    const dots = screen.getAllByTestId("panel-agent-dot").map((d) => d.getAttribute("data-dot"));
    expect(dots).toEqual(["finished", "finished", "stopped", "stale"]);
  });

  it("the unknown row's tooltip names the only fact there is - its last write", async () => {
    render(<SubagentStrip messages={MESSAGES} sessionId="s1" />);
    await waitFor(() => screen.getByTestId("panel-agents-finished-fold"));
    fireEvent.click(screen.getByTestId("panel-agents-finished-fold"));
    await waitFor(() => expect(screen.getAllByTestId("panel-agent-row")).toHaveLength(4));
    const dots = screen.getAllByTestId("panel-agent-dot");
    expect(dots[3]!.getAttribute("title")).toContain("no completion record - last write ");
    expect(dots[2]!.getAttribute("title")).toBe("stopped by the user");
  });
});

describe("1 running: the live row keeps the top, the rest is one line", () => {
  beforeEach(() => mockUsage("dddd4444dddd4444d"));

  it("shows the running row and a fold for the other three", async () => {
    render(<SubagentStrip messages={MESSAGES} sessionId="s1" />);
    await screen.findByTestId("subagents-panel");
    await waitFor(() => expect(screen.getAllByTestId("panel-agent-row")).toHaveLength(1));
    // T1829: the counts are chips on the one header row (the old separate header line is gone).
    expect(screen.getByTestId("subagents-count-running").textContent).toBe("1 running");
    expect(screen.getByTestId("panel-agents-finished-fold").textContent).toContain("3 done");
  });
});
