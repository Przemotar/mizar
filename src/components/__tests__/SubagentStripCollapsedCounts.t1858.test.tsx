// @vitest-environment jsdom
//
// T1858 (owner s850 21:41, two screenshots): a folded subagent strip read "4 running · 3 done"
// while the same strip opened read "0 running · 7 done" - and no subagent was running. The folded
// line counted on a clock that only ticked while a dispatch was open in the rendered window, so
// once every dispatch had its result, agents that went quiet never aged out of "running".
// FAILS BEFORE: after the agents fall silent past the stale window, the folded line still says
// "4 running".

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent } from "@testing-library/react";
import type { SubagentEntry } from "@/lib/subagent-view";
import { STALE_WINDOW_MS } from "@/lib/subagent-row";

const entries = vi.fn();
vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listSubagents: () => entries(),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentUsage: () => Promise.resolve(null),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));

import { SubagentStrip } from "@/components/claude/SubagentStrip";
import { useMessageStyleStore } from "@/stores/messageStyleStore";
import { useSubagentPanelStore } from "@/stores/subagentPanelStore";

const T0 = new Date(2026, 8, 23, 21, 0, 0).getTime();
const entry = (i: number, lastMs: number): SubagentEntry => ({
  agent_id: `agent${i}`,
  tool_use_id: `toolu_${i}`,
  agent_type: "ui-worker",
  description: `card ${i}`,
  model: "claude-opus-5",
  spawn_depth: 1,
  last_activity_ms: lastMs,
  first_activity_ms: T0 - 3_600_000,
  has_transcript: true,
  last_line: "Bash",
  stopped_by_user: false,
  working_dir: null,
});

const counts = () =>
  `${screen.queryByTestId("subagents-count-running")?.textContent ?? "none running"} / ${screen.getByTestId("subagents-count-done").textContent}`;

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  // four writing a moment ago, three silent for 15 min; no dispatch is open in the transcript
  entries.mockResolvedValue([
    ...[0, 1, 2, 3].map((i) => entry(i, T0 - 1_000)),
    ...[4, 5, 6].map((i) => entry(i, T0 - 900_000)),
  ]);
  window.localStorage.clear();
  useMessageStyleStore.setState({ subagentsCollapsed: true });
  useSubagentPanelStore.setState({ collapsedBySession: {} });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("T1858 the folded strip counts what the open strip counts", () => {
  it("agents that go quiet while the strip is folded leave 'running' without opening it", async () => {
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(counts()).toMatch(/4 running \/ 3 done/);

    // the four stop writing; eleven minutes pass with the strip folded
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STALE_WINDOW_MS + 60_000);
    });
    expect(counts()).toMatch(/none running \/ 7 done/);

    // opening it shows the same two numbers
    fireEvent.click(screen.getByTestId("subagent-strip-collapsed").querySelector("button")!);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(counts()).toMatch(/none running \/ 7 done/);
  });
});
