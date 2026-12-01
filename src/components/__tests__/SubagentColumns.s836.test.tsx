// @vitest-environment jsdom
//
// s836 points P + Q (owner, 22:02) - "the columns wander about".
//
// The first cell used to be the task description, ellipsised to whatever length it happened to
// have, so the clock and the token figure sat somewhere else on every row. The row is a CSS grid
// with the owner's fixed widths now (kind 11ch, model 10ch, action 1fr, clock 8ch, tokens 7ch,
// icons 5ch), and the description has left the row for the row's tooltip.
//
// jsdom computes no layout, so offsetLeft is 0 everywhere: what is assertable here is the
// DECLARATION - one identical grid template on every row, and each cell in its own column - which
// is exactly the thing that was missing. The visual check is the owner's.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import type { SubagentEntry } from "@/lib/subagent-view";

const entries = vi.fn();
const usage = vi.fn();
vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listSubagents: () => entries(),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentUsage: () => usage(),
}));

import { SubagentStrip } from "@/components/claude/SubagentStrip";

const NOW = Date.now();

/** Six rows whose content lengths differ wildly - the case that made the columns move. */
const FLEET = [
  { kind: "ui-worker", desc: "x" },
  { kind: "general-purpose", desc: "a description of a middling sort of length" },
  { kind: "researcher", desc: "a".repeat(300) },
  { kind: "a", desc: "" },
  { kind: "hub-worker", desc: "Queue watcher loop fix (relaunched, second attempt)" },
  { kind: "general-purpose", desc: "short" },
];

const entry = (i: number): SubagentEntry => ({
  agent_id: `agent${i}`,
  tool_use_id: `toolu_${i}`,
  agent_type: FLEET[i]!.kind,
  description: FLEET[i]!.desc,
  model: "claude-opus-5",
  spawn_depth: 1,
  last_activity_ms: NOW - 2_000,
  first_activity_ms: NOW - 754_000,
  has_transcript: true,
  last_line: "Bash",
  stopped_by_user: false,
  working_dir: `/tmp/worktree-${i}`,
});

beforeEach(() => {
  entries.mockResolvedValue(FLEET.map((_, i) => entry(i)));
  usage.mockResolvedValue({
    child_session_id: "c",
    input_tokens: 1,
    output_tokens: 1,
    cache_read_tokens: 0,
    cache_creation_tokens: 0,
    context_tokens: 248_800,
    model: "claude-opus-5",
    effort: "high",
    last_activity_ms: NOW - 2_000,
    agent_type: "general-purpose",
    spawn_depth: 1,
    child_count: 0,
    last_action: "Bash pnpm vitest run --reporter verbose",
    tool_calls: 12,
  });
});
afterEach(cleanup);

async function renderFleet() {
  render(<SubagentStrip messages={[]} sessionId="s1" />);
  await screen.findByTestId("subagents-panel");
  await waitFor(() => expect(screen.getAllByTestId("panel-agent-row")).toHaveLength(6));
  return screen.getAllByTestId("panel-agent-row");
}

describe("six rows of very different lengths", () => {
  it("THE CASE: every row declares the same fixed column template", async () => {
    const rows = await renderFleet();
    const templates = rows.map((r) => r.style.gridTemplateColumns);
    expect(new Set(templates).size).toBe(1);
    // R53: the kind column is the longest kind in the list (11ch minimum, 20ch cap) - still ONE
    // template for every row, which is what keeps the columns aligned.
    expect(templates[0]).toMatch(/^2ch (1[1-9]|20)ch 16ch 1fr 8ch 7ch 5ch$/);
  });

  it("each cell sits in its own grid column, in the owner's order", async () => {
    const rows = await renderFleet();
    for (const row of rows) {
      // B373: a working row's sweep track is positioned out of the grid (a decoration, no cell)
      const ids = Array.from(row.children)
        .filter((c) => !c.classList.contains("lc-subagent-sweep"))
        .map((c) => c.getAttribute("data-testid"));
      expect(ids).toEqual([
        "panel-agent-dot",
        "panel-agent-kind",
        "panel-agent-model",
        "panel-agent-activity",
        "panel-agent-elapsed",
        "panel-agent-tokens",
        "panel-agent-icons",
      ]);
    }
  });

  it("the 300-character description is nowhere on the row - it is in the tooltip", async () => {
    const rows = await renderFleet();
    const long = rows[2]!;
    expect(long.textContent).not.toContain("a".repeat(30));
    expect(long.getAttribute("title")).toContain("a".repeat(30));
    expect(long.querySelector('[data-testid="panel-agent-kind"]')!.textContent).toBe("researcher");
  });

  it("B492 / O0094: the tokens cell is bare and spelled once (248.8k); no usage read yet is empty, not 0", async () => {
    await renderFleet();
    expect(screen.getAllByTestId("panel-agent-tokens")[0]!.textContent).toBe("248.8k");
    cleanup();
    usage.mockResolvedValue({ ...(await usage()), context_tokens: 0 });
    await renderFleet();
    expect(screen.getAllByTestId("panel-agent-tokens")[0]!.textContent).toBe("");
  });

  it("the row names the KIND, not the task", async () => {
    await renderFleet();
    expect(screen.getAllByTestId("panel-agent-kind").map((e) => e.textContent)).toEqual(
      FLEET.map((f) => f.kind),
    );
  });
});
