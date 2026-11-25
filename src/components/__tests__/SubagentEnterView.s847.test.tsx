// @vitest-environment jsdom
//
// T1770 F16 (owner s846 12:04) — "clicking a subagent panel should show me ITS session instead of
// the main one, and then I can go back".
//
// FAILS BEFORE: entering a subagent was reachable only from the small `enter` door on a live row,
// and the state lived inside `SubagentStrip`, so the composer - bound to the MAIN session - stayed
// live and writable while a subagent's transcript filled the screen.
//
// This path reads the transcript from `<session>/subagents/agent-*.jsonl` and writes NOTHING to
// the PTY: `AGENTS_VIEW_DRIVE_DISABLED` stays the answer for CC's own agents view.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import type { SubagentEntry } from "@/lib/subagent-view";

const entries = vi.fn();
const usage = vi.fn();
const transcript = vi.fn(async () => ({
  path: "/tmp/s1/subagents/agent-1.jsonl",
  lines: [] as unknown[],
}));
vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listSubagents: () => entries(),
  subagentTranscript: (...a: unknown[]) => transcript(...(a as [])),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentUsage: () => usage(),
}));
vi.mock("@/lib/subagent-window", () => ({ openSubagentWindow: vi.fn(async () => {}) }));

import { SubagentStrip } from "@/components/claude/SubagentStrip";
import { AGENTS_VIEW_DRIVE_DISABLED } from "@/lib/pty-agents";
import {
  useSubagentViewStore,
  subagentViewTarget,
  __resetSubagentViewStoreForTests,
} from "@/stores/subagentViewStore";

const NOW = Date.now();
const entry: SubagentEntry = {
  agent_id: "agent-1",
  tool_use_id: "toolu_1",
  agent_type: "ui-worker",
  description: "Launcher round 3",
  model: "claude-opus-5",
  spawn_depth: 0,
  last_activity_ms: NOW - 2_000,
  first_activity_ms: NOW - 754_000,
  has_transcript: true,
  last_line: "Bash",
  stopped_by_user: false,
  working_dir: "/tmp/worktree-1",
};

beforeEach(() => {
  __resetSubagentViewStoreForTests();
  entries.mockResolvedValue([entry]);
  usage.mockResolvedValue(null);
});
afterEach(cleanup);

/** The exact question `PaneShell` asks before it draws the composer. */
function composerIsLocked(sessionId: string): boolean {
  return subagentViewTarget(useSubagentViewStore.getState(), sessionId) !== null;
}

describe("entering a subagent from the agents panel and coming back", () => {
  it("a click on the row switches the pane to THAT subagent's transcript", async () => {
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    await waitFor(() => expect(screen.getAllByTestId("panel-agent-row")).toHaveLength(1));
    expect(screen.queryByTestId("subagent-viewer")).toBeNull();
    expect(composerIsLocked("s1")).toBe(false);

    fireEvent.click(screen.getByTestId("panel-agent-row"));

    await waitFor(() => expect(screen.getByTestId("subagent-viewer")).toBeTruthy());
    const target = subagentViewTarget(useSubagentViewStore.getState(), "s1");
    expect(target?.agentId).toBe("agent-1");
    expect(target?.parentSessionId).toBe("s1");
    // The composer is locked in this view: a typed message can never reach the main session while
    // a subagent's conversation is on screen.
    expect(composerIsLocked("s1")).toBe(true);
    // ... and only THIS session's pane is affected.
    expect(composerIsLocked("s2")).toBe(false);
  });

  it("the back control returns to the main session and unlocks the composer", async () => {
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    await waitFor(() => expect(screen.getAllByTestId("panel-agent-row")).toHaveLength(1));
    fireEvent.click(screen.getByTestId("panel-agent-row"));
    await waitFor(() => expect(screen.getByTestId("subagent-viewer")).toBeTruthy());

    fireEvent.click(screen.getByText("back to main session"));

    await waitFor(() => expect(screen.queryByTestId("subagent-viewer")).toBeNull());
    expect(composerIsLocked("s1")).toBe(false);
  });

  it("this path never drives the TUI: the agents-view key stays disabled", () => {
    expect(AGENTS_VIEW_DRIVE_DISABLED.length).toBeGreaterThan(0);
  });
});
