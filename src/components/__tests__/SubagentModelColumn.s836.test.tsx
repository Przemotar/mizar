// @vitest-environment jsdom
//
// s836 point G — the model column: family + generation, fixed width, effort as one letter
// (s837 point 8: a plain capital token, no superscript glyph).
//
// Six agents across three model families and four efforts. What is pinned: the column is
// FIXED-WIDTH (so the clock and the token figure behind it never move when "Haiku 4.5" follows
// "Opus 5"), the flexible cell is still the tool one, and the effort letter appears only when a
// source reports an effort - the child's own transcript first, the pane second (marked inherited
// in the tooltip), nothing at all when neither knows.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import type { SubagentEntry } from "@/lib/subagent-view";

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

/** Three families, four efforts, one with no effort at all (the inherited case). */
const FLEET = [
  { model: "claude-opus-5[1m]", effort: "medium", want: "Opus 5", letter: "med" },
  { model: "claude-opus-5-20260115", effort: "high", want: "Opus 5", letter: "high" },
  { model: "claude-sonnet-4-5", effort: "low", want: "Sonnet 4.5", letter: "low" },
  { model: "claude-haiku-4-5-20250101", effort: "max", want: "Haiku 4.5", letter: "max" },
  { model: "claude-sonnet-4-5", effort: null, want: "Sonnet 4.5", letter: null },
  { model: "claude-haiku-4-5", effort: "medium", want: "Haiku 4.5", letter: "med" },
];

const entry = (n: number): SubagentEntry => ({
  agent_id: `agent${n}`,
  tool_use_id: `toolu_${n}`,
  agent_type: "general-purpose",
  description: `worker-${n} with a description long enough to need an ellipsis in the name cell`,
  model: "opus",
  spawn_depth: 1,
  last_activity_ms: NOW - 2_000,
  first_activity_ms: NOW - 754_000,
  has_transcript: true,
  last_line: "Bash",
  stopped_by_user: false,
  working_dir: `/tmp/worktree-${n}`,
});

beforeEach(() => {
  entries.mockResolvedValue(FLEET.map((_, i) => entry(i)));
  usageFor.mockImplementation((toolUseId: string) => {
    const i = Number(String(toolUseId).replace("toolu_", ""));
    const f = FLEET[i]!;
    return Promise.resolve({
      child_session_id: "c",
      input_tokens: 500_000,
      output_tokens: 4_000,
      cache_read_tokens: 400_000,
      cache_creation_tokens: 10_000,
      context_tokens: 248_800,
      model: f.model,
      effort: f.effort,
      last_activity_ms: NOW - 2_000,
      agent_type: "general-purpose",
      spawn_depth: 1,
      child_count: 0,
      last_action: "Bash pnpm vitest run --reporter verbose --coverage --silent=false",
      tool_calls: 12,
    });
  });
});
afterEach(cleanup);

async function renderFleet(paneEffort?: string) {
  render(<SubagentStrip messages={[]} sessionId="s1" paneEffort={paneEffort} />);
  await screen.findByTestId("subagents-panel");
  await waitFor(() => expect(screen.getAllByTestId("panel-agent-row")).toHaveLength(FLEET.length));
  await waitFor(() =>
    expect(screen.getAllByTestId("panel-agent-model")[0]!.textContent).toContain("Opus 5"),
  );
}

describe("the model column at six agents", () => {
  it("shows family AND generation for every family", async () => {
    await renderFleet();
    const cells = screen.getAllByTestId("panel-agent-model").map((e) => e.textContent ?? "");
    for (const [i, f] of FLEET.entries()) expect(cells[i]).toContain(f.want);
  });

  it("is fixed-width, so the clock and the tokens behind it never move", async () => {
    await renderFleet();
    // s836 point P: the width is the GRID's (10ch, third column) rather than an inline one, and
    // it is the same declaration on every row - which is what stopped the columns wandering.
    for (const row of screen.getAllByTestId("panel-agent-row")) {
      expect(row.style.gridTemplateColumns).toContain("16ch");
    }
    for (const cell of screen.getAllByTestId("panel-agent-model")) {
      expect(cell.style.textOverflow).toBe("ellipsis");
    }
    for (const cell of screen.getAllByTestId("panel-agent-activity")) {
      expect(cell.style.textOverflow).toBe("ellipsis");
    }
  });

  it("carries the effort as a SHORT word (T1873: low · med · high · xhigh · max), from the subagent's own transcript", async () => {
    await renderFleet();
    const marks = screen.getAllByTestId("panel-agent-effort");
    // five of six agents report their own effort; the sixth reports none and gets NO letter
    expect(marks).toHaveLength(5);
    // s837 point 8: the letter is a token after a separator, in the row's own size - not a
    // superscript glyph. The cell therefore reads " \u00b7 M".
    expect(marks.map((m) => (m.textContent ?? "").trim().replace(/^\u00b7\s*/, ""))).toEqual(
      FLEET.filter((f) => f.letter).map((f) => f.letter),
    );
  });

  // s837 point 8 (owner: the superscript effort is unreadable): the letter is drawn at the row's
  // own size, in the row's own colour - so it is NOT a <sup>, and it sets no font-size or colour of
  // its own, inheriting the model cell's.
  it("the effort token is the same size and colour as the model name", async () => {
    await renderFleet();
    for (const mark of screen.getAllByTestId("panel-agent-effort")) {
      expect(mark.tagName).toBe("SPAN");
      expect(mark.style.fontSize).toBe("");
      expect(mark.style.color).toBe("");
      expect(mark.style.opacity).toBe("");
      expect(mark.parentElement?.getAttribute("data-testid")).toBe("panel-agent-model");
    }
  });

  it("falls back to the PANE's effort for the agent whose transcript has none, and says so", async () => {
    await renderFleet("high");
    const marks = screen.getAllByTestId("panel-agent-effort");
    expect(marks).toHaveLength(6);
    // s836 point Q: the detail lives in the ROW's tooltip now, not in a per-cell one.
    const rows = screen.getAllByTestId("panel-agent-row");
    expect(rows[4]!.getAttribute("title")).toContain("inherited");
    expect(rows[0]!.getAttribute("title")).not.toContain("inherited");
  });

  it("the ROW tooltip carries the description, the full id, the effort, the start and the dir", async () => {
    await renderFleet();
    const title = screen.getAllByTestId("panel-agent-row")[3]!.getAttribute("title") ?? "";
    expect(title).toContain("claude-haiku-4-5-20250101");
    // L12 point 1 (T1784): the effort sentence is the pure column's, so every surface that prints
    // an effort says the same thing about where it came from.
    expect(title).toContain("Reasoning effort max");
    expect(title).toContain("Started ");
    expect(title).toContain("/tmp/worktree-3");
    // s836 point Q: the description the row no longer prints, and the branch nothing records.
    expect(title).toContain("worker-3 with a description");
    expect(title).toContain("Worktree branch: not recorded");
  });
});
