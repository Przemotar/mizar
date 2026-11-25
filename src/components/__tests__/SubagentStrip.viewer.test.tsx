// @vitest-environment jsdom
//
// T1736 (s829) — the strip as a DOOR, and the invariant that makes the door safe to use.
//
// His ask was two things: see the status the way Claude Code shows it, and be able to ENTER a
// subagent. The second one is only worth having if coming back costs nothing — hence the T254
// assertion at the bottom: the session pane's DOM nodes must be the SAME OBJECTS after a round
// trip, i.e. the viewer covers the pane rather than replacing its subtree.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act, configure, waitFor } from "@testing-library/react";

// s839 — every wait in this file is on a state change behind an awaited `subagentTranscript()`, and
// Testing Library's default 1000 ms is a wall-clock budget, not a work budget. MEASURED: one run in
// eighteen full-suite runs went red here at `findByTestId("subagent-viewer")` while the machine was
// at load 45 (the printed DOM showed the strip fully rendered and the viewer simply not yet open).
// Extending the wait cannot hide a regression — a viewer that never opens still fails, four seconds
// later — whereas a timeout tuned to an idle machine turns a busy one into a false red.
configure({ asyncUtilTimeout: 5000 });
// s842 — and the budget the waits above are spent from has to be BIGGER than they are. It was not:
// vitest's default test timeout is also 5000, so a wait that used its whole budget hit the test's
// deadline first and died as "timed out in 5000ms" with nothing printed — which is exactly what the
// nightly caught. The waiter must be the one that reports.
vi.setConfig({ testTimeout: 15000 });
import type { RenderedMessage } from "@/lib/claude-session";
import type { SubagentEntry } from "@/lib/subagent-view";
import { __resetSubagentViewStoreForTests } from "@/stores/subagentViewStore";

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= NoopResizeObserver;

vi.mock("@/components/claude/Messages", () => ({
  Messages: () => <div data-testid="messages-stub" />,
}));

const entries = vi.fn<() => Promise<SubagentEntry[]>>();
const transcripts = vi.fn(async () => ({
  agent_id: "run01",
  path: "/x.jsonl",
  messages: [],
  agent_type: "general-purpose",
  description: "Worker J: subagent viewer",
  model: null,
  last_activity_ms: null,
}));
const openWindow = vi.fn(async () => "detached_subagent_run01");

vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listSubagents: () => entries(),
  subagentTranscript: () => transcripts(),
}));
vi.mock("@/lib/subagent-window", () => ({
  openSubagentWindow: (...a: unknown[]) => openWindow(...(a as [])),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ptySendKeys: async () => {},
  subagentUsage: async () => null,
}));

import { SubagentStrip } from "@/components/claude/SubagentStrip";
import { usePtyAgentsStore } from "@/stores/ptyAgentsStore";

// s847 T1785 — PINNED CLOCK. Every instant in this file used to be the wall clock at MODULE LOAD
// (`Date.now() - 2_000`), while the strip decides a row's liveness against `Date.now()` at RENDER.
// In a parallel full run this file can wait minutes for its worker, so "two seconds ago" became
// "four minutes ago" and the row's door was shut before the case clicked it. `toFake: ["Date"]`
// freezes the date only — the timer functions stay real, so the waits above still work unchanged.
const NOW = Date.parse("2026-09-15T12:00:00.000Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

const ENTRY: SubagentEntry = {
  agent_id: "run01",
  tool_use_id: "toolu_RUN",
  agent_type: "general-purpose",
  description: "Worker J: subagent viewer",
  model: "claude-opus-5",
  spawn_depth: 1,
  last_activity_ms: NOW - 2_000,
  has_transcript: true,
  last_line: "Bash",
  stopped_by_user: false,
};

/** One live `Agent` dispatch with no tool_result — the transcript-derived strip's own input. */
function dispatch(): RenderedMessage[] {
  return [
    {
      id: "m1",
      role: "assistant",
      timestamp: NOW - 5000,
      finalized: true,
      contentBlocks: [
        {
          type: "tool_use",
          toolUseId: "toolu_RUN",
          toolName: "Agent",
          input: { description: "Worker J: subagent viewer", subagent_type: "general-purpose" },
        } as RenderedMessage["contentBlocks"][number],
      ],
    },
  ];
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  usePtyAgentsStore.getState().clearAll();
  // T1770 F16: which subagent a pane is reading is a per-session store now, so a case that ENTERS
  // one has to leave it - otherwise the next case renders already inside the viewer.
  __resetSubagentViewStoreForTests();
  entries.mockReset();
  openWindow.mockClear();
});

describe("the strip's rows carry the agent's last activity line", () => {
  it("shows what the agent is doing, read from its own transcript", async () => {
    entries.mockResolvedValue([ENTRY]);
    render(<SubagentStrip messages={dispatch()} sessionId="s1" />);
    await waitFor(() =>
      expect(screen.getByTestId("panel-agent-activity").textContent).toBe("Bash"),
    );
  });

  // T1784 (owner s847 09:27, the `?` activity line): an agent nothing is known about is not a
  // question mark on a live row - the launcher says the one thing it does know, that the agent is
  // working, and never guesses at WHAT. The door stays shut while there is no transcript.
  it("no transcript yet: the row says `working`, never `?`", async () => {
    entries.mockResolvedValue([]); // Claude Code has not written the subagent file yet
    render(<SubagentStrip messages={dispatch()} sessionId="s1" />);
    const activity = await screen.findByTestId("panel-agent-activity");
    expect(activity.textContent).toBe("working");
    const row = screen.getByTestId("panel-agent-row");
    expect(row.textContent).not.toContain("?");
  });

  // T1784 replaced the case that stood here ("Claude Code's own strip prints its four values
  // verbatim"): CC's strip no longer draws a row, it only says which types are alive.
  it("Claude Code's strip contributes liveness, not rows", async () => {
    entries.mockResolvedValue([]);
    usePtyAgentsStore.getState().setStrip("s1", {
      attachable: true,
      doneOnly: false,
      backgroundDialog: false,
      rows: [
        { type: "general-purpose", activity: "Worker J: subagent viewer", elapsed: "31s", focused: false },
      ],
    });
    render(<SubagentStrip messages={dispatch()} sessionId="s1" />);
    const row = await screen.findByTestId("panel-agent-row");
    // CC's own figures never reach the panel — the clock and the tokens are the launcher's.
    expect(row.textContent).not.toContain("31s");
    expect(row.querySelector('[data-testid="panel-agent-dot"]')!.getAttribute("data-dot")).toBe(
      "working",
    );
  });
});

describe("entering a subagent", () => {
  it("a row's enter control switches the pane into the subagent, unmistakably marked", async () => {
    entries.mockResolvedValue([ENTRY]);
    render(<SubagentStrip messages={dispatch()} sessionId="s1" />);
    // The row exists from the dispatch alone; it becomes a DOOR when the subagent's file lands.
    await waitFor(() => expect((screen.getByText("Open") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByText("Open"));
    const crumb = await screen.findByTestId("subagent-breadcrumb");
    expect(crumb.textContent).toContain("subagent");
    expect(crumb.textContent).toContain("Worker J: subagent viewer");
  });

  it("the Pop out button (T1829: a labeled text button) opens the same subagent in its own window", async () => {
    entries.mockResolvedValue([ENTRY]);
    render(<SubagentStrip messages={dispatch()} sessionId="s1" />);
    await waitFor(() => expect((screen.getByText("Pop out") as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(screen.getByText("Pop out"));
    });
    // Visual audit M11: the window opens knowing the one status (no report yet = running).
    expect(openWindow).toHaveBeenCalledWith("s1", "run01", "Worker J: subagent viewer", "running");
  });

  it("a row that cannot be resolved to a transcript is INERT and says why — never a wrong door", async () => {
    // T1784: the dispatch is on the panel (the transcript shows it) but Claude Code has written
    // no subagent file for it yet, so there is nothing to enter.
    entries.mockResolvedValue([]);
    render(<SubagentStrip messages={dispatch()} sessionId="s1" />);
    const row = await screen.findByTestId("panel-agent-row");
    const enter = screen.getByText("Open") as HTMLButtonElement;
    expect(enter.disabled).toBe(true);
    expect(enter.title).toMatch(/could not be matched/i);
    fireEvent.click(enter);
    fireEvent.click(row);
    expect(screen.queryByTestId("subagent-viewer")).toBeNull();
  });
});

describe("T254 — the round trip does not remount the session pane", () => {
  it("the pane's DOM nodes are the SAME OBJECTS after enter → Esc", async () => {
    entries.mockResolvedValue([ENTRY]);
    // Stand in for the real pane: `.lc-pane-body` is the positioned ancestor the overlay covers,
    // and the session's own transcript is its sibling.
    render(
      <div className="lc-pane-body" style={{ position: "relative" }}>
        <div data-testid="session-list">
          <span data-testid="session-message">a settled turn</span>
        </div>
        <SubagentStrip messages={dispatch()} sessionId="s1" />
      </div>,
    );
    // s842 — this test used to WAIT for the strip and then for the viewer (`findByTestId`), and it
    // timed out at 5000 ms in a nightly full run under load. Both deadlines were the same number:
    // `asyncUtilTimeout` is 5000 above and the vitest test budget is 5000, so a wait that needs its
    // whole budget kills the test before the waiter can report anything. The waiting was never
    // needed: every state change here sits behind a MOCKED promise, so flushing it inside `act`
    // settles the DOM deterministically — no wall-clock polling, nothing load can stretch. The
    // assertions below are synchronous, which is also what makes a real regression fail instantly
    // with the DOM printed instead of a bare timeout.
    await act(async () => {});
    await waitFor(() => expect((screen.getByText("Open") as HTMLButtonElement).disabled).toBe(false));
    const listBefore = screen.getByTestId("session-list");
    const msgBefore = screen.getByTestId("session-message");

    await act(async () => {
      fireEvent.click(screen.getByText("Open"));
    });
    expect(screen.getByTestId("subagent-viewer")).toBeTruthy();
    // the session's nodes are still in the document WHILE the subagent is shown — covered, not
    // replaced; that is what makes the return free.
    expect(screen.getByTestId("session-message")).toBe(msgBefore);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("subagent-viewer")).toBeNull();
    expect(screen.getByTestId("session-list")).toBe(listBefore);
    expect(screen.getByTestId("session-message")).toBe(msgBefore);
  });
});
