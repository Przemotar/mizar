// @vitest-environment jsdom
//
// T1829 (owner s849) — the subagent panel redesign. His words: "the button that minimizes the
// subagents window is barely visible" and "with the session width limit set, the subagent panel is
// still full width". Acceptance:
//   · the whole header row toggles; the collapsed line keeps the running / done counts;
//   · the fold is remembered per pane;
//   · with the width limit on, the panel's edges are the composer column's (one width token).

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SubagentEntry } from "@/lib/subagent-view";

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
import { ContentWidthBlock, ContentWidthColumn } from "@/components/pane/ContentWidthColumn";
import { useMessageStyleStore } from "@/stores/messageStyleStore";
import { useSubagentPanelStore } from "@/stores/subagentPanelStore";

const NOW = Date.now();
const entry = (i: number, lastMs: number): SubagentEntry => ({
  agent_id: `agent${i}`,
  tool_use_id: `toolu_${i}`,
  agent_type: "run-worker",
  description: `card ${i}`,
  model: "claude-opus-5",
  spawn_depth: 1,
  last_activity_ms: lastMs,
  first_activity_ms: NOW - 1_000_000,
  has_transcript: true,
  last_line: "Bash",
  stopped_by_user: false,
  working_dir: `/tmp/wt-${i}`,
});

beforeEach(() => {
  // One writing right now (running), two silent for 15 min (done / unknown).
  entries.mockResolvedValue([entry(0, NOW - 1000), entry(1, NOW - 900_000), entry(2, NOW - 900_000)]);
  window.localStorage.clear();
  useMessageStyleStore.setState({ subagentsCollapsed: false });
  useSubagentPanelStore.setState({ collapsedBySession: {} });
});
afterEach(cleanup);

describe("T1829 the header row is the toggle", () => {
  it("expanded: the toggle says Hide, the counts are chips; a click folds to ONE line that keeps both counts", async () => {
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    await screen.findByTestId("subagents-panel");
    const head = screen.getByTestId("subagents-fold");
    expect(head.tagName).toBe("BUTTON");
    expect(head.className).toContain("lc-subagents-head");
    expect(head.textContent).toMatch(/Hide/);
    await waitFor(() => expect(screen.getByTestId("subagents-count-running").textContent).toBe("1 running"));
    expect(screen.getByTestId("subagents-count-done").textContent).toBe("2 done");
    // The running chip carries the animated dot.
    expect(screen.getByTestId("subagents-count-running").querySelector(".lc-dot--working")).not.toBeNull();

    fireEvent.click(head);
    const line = await screen.findByTestId("subagent-strip-collapsed");
    expect(screen.queryByTestId("subagents-panel")).toBeNull();
    expect(line.textContent).toMatch(/Show/);
    expect(line.textContent).toMatch(/1 running/);
    expect(line.textContent).toMatch(/2 done/);
    expect(line.querySelector(".lc-dot--working")).not.toBeNull();

    fireEvent.click(screen.getByTestId("subagents-fold"));
    await screen.findByTestId("subagents-panel");
  });

  it("the fold is per pane: folding s1 leaves s2 open, and s1's fold survives a remount", async () => {
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    await screen.findByTestId("subagents-panel");
    fireEvent.click(screen.getByTestId("subagents-fold"));
    await screen.findByTestId("subagent-strip-collapsed");
    cleanup();
    render(<SubagentStrip messages={[]} sessionId="s2" />);
    await screen.findByTestId("subagents-panel");
    cleanup();
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    await screen.findByTestId("subagent-strip-collapsed");
    expect(useSubagentPanelStore.getState().collapsedBySession).toEqual({ s1: true });
  });

  it("row actions are labeled text buttons, never icon-only", async () => {
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    await waitFor(() => expect(screen.getAllByTestId("panel-agent-row").length).toBeGreaterThan(0));
    const actions = screen.getAllByTestId("panel-agent-icons")[0]!;
    expect([...actions.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Open", "Pop out"]);
  });
});

describe("T1829 the panel follows the session width limit", () => {
  it("the panel's width block and the composer's column take the SAME cap from the ONE width token", () => {
    render(
      <>
        <ContentWidthBlock>
          <div data-testid="panel-side" />
        </ContentWidthBlock>
        <ContentWidthColumn>
          <div data-testid="composer-side" />
        </ContentWidthColumn>
      </>,
    );
    const block = screen.getByTestId("content-width-block");
    const column = screen.getByTestId("content-width-column");
    expect(block.style.maxWidth).toBe("1080px");
    // T1841: the column's cap is the same token plus the insets it carries as padding, so the
    // INNER boxes are the same width (measured on the audit instance: equal edges).
    expect(column.style.maxWidth).toBe(`calc(${block.style.maxWidth} + var(--lc-col-pad-l) + var(--lc-col-pad-r))`);
    expect(block.style.margin).toBe(column.style.margin);
  });

  it("StreamView renders the subagent panel INSIDE that width block", () => {
    const src = readFileSync(join(process.cwd(), "src", "components", "stream-view", "StreamView.tsx"), "utf8");
    // B64: the block also carries the hide-while-a-question-waits flag.
    // B127: the block is the shared bottom stack's width block; the panel's own box sits in it.
    expect(src).toMatch(/<ContentWidthBlock testId="bottom-stack-width-block">[\s\S]*?data-testid="subagents-width-block"[^>]*>\s*<SubagentStrip[\s\S]*?\/>\s*<\/div>\s*<\/div>\s*<\/ContentWidthBlock>/);
  });
});
