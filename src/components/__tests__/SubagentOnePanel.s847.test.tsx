// @vitest-environment jsdom
//
// T1784 (owner ruling) — ONE subagent panel, drawn from the transcript.
//
// What he saw: the panel changed shape mid-run. Claude Code draws its own agents strip for a few
// seconds after a dispatch, and while it was on screen the launcher rendered CC's rows
// ("2 AGENTS (CLAUDE CODE)" · no model · no effort · `?` for the activity); when the strip
// scrolled away the transcript-derived tray took over with different columns. His ruling: one
// panel, the launcher's own, fed from the transcript; CC's strip is a LIVENESS signal only.
//
// The fixture is his case: two dispatches (run-worker / opus / medium, ui-worker / opus / high)
// rendered with the strip ON SCREEN and with it GONE — one shape both times, model and effort on
// every row.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import type { RenderedMessage } from "@/lib/claude-session";
import type { SubagentEntry } from "@/lib/subagent-view";

const entries = vi.fn(async (): Promise<SubagentEntry[]> => []);
const usage = vi.fn(async (_s: string, _id: string) => null as unknown);

vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listSubagents: () => entries(),
}));
vi.mock("@/lib/subagent-window", () => ({ openSubagentWindow: async () => "w" }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ptySendKeys: async () => {},
  subagentUsage: (s: string, id: string) => usage(s, id),
}));

import { SubagentStrip } from "@/components/claude/SubagentStrip";
import { usePtyAgentsStore } from "@/stores/ptyAgentsStore";

const NOW = Date.now();

/** The s847 dispatch pair, exactly as the Agent tool records them in the parent transcript. */
function dispatches(): RenderedMessage[] {
  const dispatch = (
    id: string,
    type: string,
    description: string,
  ): RenderedMessage => ({
    id: `m-${id}`,
    role: "assistant",
    timestamp: NOW - 120_000,
    finalized: true,
    contentBlocks: [
      {
        type: "tool_use",
        toolUseId: id,
        toolName: "Agent",
        input: {
          description,
          subagent_type: type,
          model: "claude-opus-5",
          run_in_background: true,
        },
        result: { content: "Async agent launched successfully.", isError: false },
      },
    ],
  });
  return [
    dispatch("toolu_RUN", "run-worker", "Launcher batch 1"),
    dispatch("toolu_UI", "ui-worker", "Panel redesign"),
  ];
}

const USAGE: Record<string, Record<string, unknown>> = {
  toolu_RUN: {
    child_session_id: "c1",
    input_tokens: 10,
    output_tokens: 10,
    cache_read_tokens: 0,
    cache_creation_tokens: 0,
    context_tokens: 120_000,
    model: "claude-opus-5",
    effort: "medium",
    last_activity_ms: NOW - 2_000,
    agent_type: "run-worker",
    spawn_depth: 1,
    child_count: 0,
    last_action: "Bash pnpm vitest run",
    tool_calls: 4,
  },
  toolu_UI: {
    child_session_id: "c2",
    input_tokens: 10,
    output_tokens: 10,
    cache_read_tokens: 0,
    cache_creation_tokens: 0,
    context_tokens: 41_200,
    model: "claude-opus-5",
    effort: "high",
    last_activity_ms: NOW - 2_000,
    agent_type: "ui-worker",
    spawn_depth: 1,
    child_count: 0,
    last_action: "Edit SubagentStrip.tsx",
    tool_calls: 2,
  },
};

/** CC's own strip, on screen — the state that used to swap the whole panel for CC's rows. */
function putStripOnScreen() {
  usePtyAgentsStore.getState().setStrip("s1", {
    attachable: true,
    doneOnly: false,
    backgroundDialog: false,
    rows: [
      { type: "run-worker", activity: "Listing src/lib contents", elapsed: "47s", tokens: "25.5k", focused: true },
      { type: "ui-worker", activity: "Editing", elapsed: "12s", tokens: "3.1k", focused: false },
    ],
  });
}

beforeEach(() => {
  entries.mockResolvedValue([]);
  usage.mockImplementation(async (_s: string, id: string) => USAGE[id] ?? null);
});
afterEach(() => {
  cleanup();
  usePtyAgentsStore.getState().clearAll();
});

async function renderPanel() {
  render(<SubagentStrip messages={dispatches()} sessionId="s1" />);
  await screen.findByTestId("subagents-panel");
  await waitFor(() => expect(screen.getAllByTestId("panel-agent-row")).toHaveLength(2));
  return screen.getAllByTestId("panel-agent-row");
}

describe("T1784 — one panel, whatever Claude Code's screen is doing", () => {
  it("THE CASE: the same shape with the strip on screen and with it gone", async () => {
    putStripOnScreen();
    const withStrip = (await renderPanel()).map((r) => r.style.gridTemplateColumns);
    // The CC-shaped panel is gone for good: no second shape can win a frame.
    expect(screen.queryByTestId("tui-agents-strip")).toBeNull();
    expect(screen.queryByText(/agents \(claude code\)/i)).toBeNull();
    cleanup();
    usePtyAgentsStore.getState().clearAll();
    const withoutStrip = (await renderPanel()).map((r) => r.style.gridTemplateColumns);
    expect(new Set([...withStrip, ...withoutStrip]).size).toBe(1);
  });

  it("every row carries the dispatch's model and the subagent's effort", async () => {
    putStripOnScreen();
    await renderPanel();
    const models = screen.getAllByTestId("panel-agent-model").map((e) => e.textContent);
    expect(models[0]).toContain("Opus 5");
    expect(models[1]).toContain("Opus 5");
    const efforts = screen.getAllByTestId("panel-agent-effort").map((e) => e.textContent);
    expect(efforts.join(" ")).toContain("med");
    expect(efforts.join(" ")).toContain("high");
  });

  it("the kinds are the dispatched types, not what CC's strip happened to print", async () => {
    await renderPanel();
    expect(screen.getAllByTestId("panel-agent-kind").map((e) => e.textContent)).toEqual([
      "run-worker",
      "ui-worker",
    ]);
  });

  it("the `?` activity is gone: the last transcript action, or the word working", async () => {
    // Nothing known about either agent — the state that printed `?` on CC's strip.
    usage.mockResolvedValue(null);
    putStripOnScreen();
    const rows = await renderPanel();
    for (const row of rows) {
      const activity = row.querySelector('[data-testid="panel-agent-activity"]')!;
      expect(activity.textContent).not.toBe("?");
      expect(activity.textContent).toBe("working");
    }
  });

  it("CC's strip is a liveness signal: a dispatch it lists is working, and it draws no row", async () => {
    usage.mockResolvedValue(null);
    putStripOnScreen();
    const rows = await renderPanel();
    for (const row of rows) {
      expect(row.querySelector('[data-testid="panel-agent-dot"]')!.getAttribute("data-dot")).toBe(
        "working",
      );
    }
    // The strip's own text never reaches the panel.
    expect(screen.queryByText("Listing src/lib contents")).toBeNull();
  });
});
