// @vitest-environment jsdom
//
// s836 point N (owner, 22:02) - only the row's first text reacted to a click. The WHOLE row is the
// door now: clicking anywhere on it (the clock column is the card's named case) opens that
// subagent's transcript, while the two icons on the right keep their own actions.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent, within } from "@testing-library/react";
import type { SubagentEntry } from "@/lib/subagent-view";
import type { openSubagentWindow } from "@/lib/subagent-window";

const entries = vi.fn();
const usage = vi.fn();
const openWindow = vi.fn(async (..._a: Parameters<typeof openSubagentWindow>) => "");
vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listSubagents: () => entries(),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentUsage: () => usage(),
}));
vi.mock("@/lib/subagent-window", () => ({
  openSubagentWindow: (...a: Parameters<typeof openSubagentWindow>) => openWindow(...a),
}));

import { SubagentStrip } from "@/components/claude/SubagentStrip";
// T1770 F16: the "which subagent is on screen" state is a per-session store now - reset it, or one
// case leaves the next one already inside a viewer.
import { __resetSubagentViewStoreForTests } from "@/stores/subagentViewStore";

const NOW = Date.now();
const entry: SubagentEntry = {
  agent_id: "agent-1",
  tool_use_id: "toolu_1",
  agent_type: "ui-worker",
  description: "Launcher round 3",
  model: "claude-opus-5",
  spawn_depth: 1,
  last_activity_ms: NOW - 2_000,
  first_activity_ms: NOW - 754_000,
  has_transcript: true,
  last_line: "Bash",
  stopped_by_user: false,
  working_dir: "/tmp/worktree-1",
};

beforeEach(() => {
  __resetSubagentViewStoreForTests();
  openWindow.mockClear();
  entries.mockResolvedValue([entry]);
  usage.mockResolvedValue({
    child_session_id: "c",
    input_tokens: 1,
    output_tokens: 1,
    cache_read_tokens: 0,
    cache_creation_tokens: 0,
    context_tokens: 1000,
    model: "claude-opus-5",
    effort: "high",
    last_activity_ms: NOW - 2_000,
    agent_type: "ui-worker",
    spawn_depth: 1,
    child_count: 0,
    last_action: "Bash pnpm vitest run",
    tool_calls: 3,
  });
});
afterEach(cleanup);

async function renderRow() {
  render(<SubagentStrip messages={[]} sessionId="s1" />);
  await screen.findByTestId("subagents-panel");
  await waitFor(() => expect(screen.getAllByTestId("panel-agent-row")).toHaveLength(1));
  return screen.getByTestId("panel-agent-row");
}

describe("the whole row is the door", () => {
  it("THE CASE: a click on the CLOCK column opens the subagent viewer", async () => {
    await renderRow();
    expect(screen.queryByTestId("subagent-viewer")).toBeNull();
    fireEvent.click(screen.getByTestId("panel-agent-elapsed"));
    await waitFor(() => expect(screen.getByTestId("subagent-viewer")).toBeTruthy());
  });

  it("a click on the tokens column does the same", async () => {
    await renderRow();
    fireEvent.click(screen.getByTestId("panel-agent-tokens"));
    await waitFor(() => expect(screen.getByTestId("subagent-viewer")).toBeTruthy());
  });

  it("the row says it is clickable before the click", async () => {
    const row = await renderRow();
    expect(row.className).toContain("lc-subagent-row");
  });

  it("the Pop out button keeps its OWN action - it does not also open the pane view", async () => {
    const row = await renderRow();
    const icons = row.querySelector('[data-testid="panel-agent-icons"]')!;
    // T1829: labeled text buttons, "Open" then "Pop out".
    fireEvent.click(within(icons as HTMLElement).getByText("Pop out"));
    expect(openWindow).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("subagent-viewer")).toBeNull();
  });
});
