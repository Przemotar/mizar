// @vitest-environment jsdom
//
// s836 points 10 + P + Q — the row's COLUMN CONTRACT at 1, 3 and 6 agents.
//
// s836 point P (owner, 22:02): the columns WANDERED, because the first cell was a
// variable-length description. The row is a CSS GRID with the owner's fixed widths now, so the
// cells start at the same x on every row whatever they hold; only the "what it is doing" column
// flexes. Point Q fixes the ORDER: dot, worker kind, model + effort, current action, clock,
// tokens, icons - and the task description leaves the row for the row's tooltip.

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

// s847 T1785 — the clock is PINNED, it is not read. `NOW` used to be the wall clock at MODULE
// LOAD while the row's own elapsed counter reads `Date.now()` at RENDER: in a parallel full run
// the gap between the two grows with the load, and the clock assertion below (`12:3x`) went red
// once the file waited more than five seconds for its turn. `toFake: ["Date"]` freezes the date
// only — the timer functions stay real, so the strip's poll and the Testing Library waits run.
const NOW = Date.parse("2026-09-15T12:00:00.000Z");
const entry = (n: number): SubagentEntry => ({
  agent_id: `agent${n}`,
  tool_use_id: `toolu_${n}`,
  agent_type: "general-purpose",
  description: `worker-${n} with a description long enough to need an ellipsis in the name cell`,
  model: "opus",
  spawn_depth: 1,
  last_activity_ms: NOW - 2_000,
  first_activity_ms: NOW - 754_000, // 12:34
  has_transcript: true,
  last_line: "Bash",
  stopped_by_user: false,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  usage.mockResolvedValue({
    child_session_id: "c",
    input_tokens: 500_000,
    output_tokens: 4_000,
    cache_read_tokens: 400_000,
    cache_creation_tokens: 10_000,
    context_tokens: 248_800,
    model: "claude-opus-5[1m]",
    last_activity_ms: NOW - 2_000,
    agent_type: "general-purpose",
    spawn_depth: 1,
    child_count: 0,
    last_action: "Bash pnpm vitest run --reporter verbose --coverage --silent=false",
    tool_calls: 12,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function renderAgents(n: number) {
  entries.mockResolvedValue(Array.from({ length: n }, (_, i) => entry(i + 1)));
  render(<SubagentStrip messages={[]} sessionId="s1" />);
  await screen.findByTestId("subagents-panel");
  await waitFor(() => expect(screen.getAllByTestId("panel-agent-row")).toHaveLength(n));
  return screen.getAllByTestId("panel-agent-row");
}

describe.each([1, 3, 6])("the row at %i agent(s)", (n) => {
  it("keeps the same cells, in order, on every row", async () => {
    const rows = await renderAgents(n);
    for (const row of rows) {
      const ids = Array.from(row.querySelectorAll("[data-testid]")).map((e) =>
        e.getAttribute("data-testid"),
      );
      expect(ids.filter((id) => id !== "panel-agent-effort")).toEqual([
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

  it("is a grid with the owner's fixed widths - only the action column flexes", async () => {
    const rows = await renderAgents(n);
    for (const row of rows) {
      expect(row.style.display).toBe("grid");
      // dot | kind 11ch | model 10ch | action 1fr | clock 8ch | tokens 7ch | icons 5ch
      // R53: kind = the longest kind in the list, 11ch minimum, 20ch cap.
      expect(row.style.gridTemplateColumns).toMatch(/^2ch (1[1-9]|20)ch 16ch 1fr 8ch 7ch 5ch$/);
      const activity = row.querySelector<HTMLElement>('[data-testid="panel-agent-activity"]')!;
      expect(activity.style.textOverflow).toBe("ellipsis");
      expect(activity.style.whiteSpace).toBe("nowrap");
      for (const id of ["panel-agent-elapsed", "panel-agent-tokens"]) {
        const cell = row.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
        expect(cell.style.textAlign).toBe("right");
        expect(cell.style.fontVariantNumeric).toBe("tabular-nums");
      }
    }
  });

  it("every row states the same column template, however long its content is", async () => {
    const rows = await renderAgents(n);
    const templates = new Set(rows.map((r) => r.style.gridTemplateColumns));
    expect(templates.size).toBe(1);
  });

  it("the task description is OFF the row and in its tooltip", async () => {
    const rows = await renderAgents(n);
    for (const row of rows) {
      expect(row.textContent).not.toContain("with a description long enough");
      expect(row.getAttribute("title")).toContain("with a description long enough");
      expect(row.querySelector('[data-testid="panel-agent-kind"]')!.textContent).toBe(
        "general-purpose",
      );
    }
  });

  it("prints the measured clock and the bare token figure", async () => {
    await renderAgents(n);
    const clocks = screen.getAllByTestId("panel-agent-elapsed").map((e) => e.textContent);
    // first_activity_ms is 754 s ago; the tick may have advanced a second or two.
    expect(clocks.every((c) => /^12:3\d$/.test(c ?? ""))).toBe(true);
    // T1784 (s847): the row is drawn from the dispatch and the token figure arrives with the
    // usage poll, so this is a WAIT. Taken synchronously it went red once in a full-suite run
    // under load ('' instead of 248.8k) — a false red about timing, not about the column.
    await waitFor(() =>
      expect(screen.getAllByTestId("panel-agent-tokens")[0]!.textContent).toBe("248.8k"),
    );
  });
});
