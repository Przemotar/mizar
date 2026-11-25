// @vitest-environment jsdom
//
// T1769 (owner, s845 15:59 + 16:04) — the points of the quick-fix batch that live in components:
//   3. the subagents panel folds to ONE line, and the fold is remembered;
//   4. the "Unanswered" pin is gone from the tree;
//   5. an empty composer stays one line high when its width changes (the pane it mounted in was
//      not the width it ended up at);
//   7. the session header card follows a mid-session `/model`.
//
// FAILS BEFORE: (3) nothing could fold the panel; (4) the pin rendered; (5) the fit ran only on a
// keystroke, so a height measured at the wrong width survived until he typed; (7) the card read the
// spawn's `system.init` model, which `/model` does not touch.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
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
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));

import { SubagentStrip } from "@/components/claude/SubagentStrip";
import { PaneInput } from "@/components/pane-input/PaneInput";
import { useMessageStyleStore } from "@/stores/messageStyleStore";
import { useSubagentPanelStore } from "@/stores/subagentPanelStore";
import { useLiveModelStore } from "@/stores/liveModelStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import type { Tab } from "@/stores/tabsStore";

const NOW = Date.now();
const entry = (i: number): SubagentEntry => ({
  agent_id: `agent${i}`,
  tool_use_id: `toolu_${i}`,
  agent_type: "ui-worker",
  description: `card ${i}`,
  model: "claude-opus-5",
  spawn_depth: 1,
  last_activity_ms: NOW - 900_000,
  first_activity_ms: NOW - 1_000_000,
  has_transcript: true,
  last_line: "Bash",
  stopped_by_user: false,
  working_dir: `/tmp/wt-${i}`,
});

beforeEach(() => {
  entries.mockResolvedValue([entry(0), entry(1), entry(2)]);
  usage.mockResolvedValue(null);
  window.localStorage.clear();
  useMessageStyleStore.setState({ subagentsCollapsed: false });
  // B127: these pin the panel opened and folded by hand; an untouched idle pane folds itself.
  useSubagentPanelStore.setState({ collapsedBySession: { s1: false, s2: false } });
  useLiveModelStore.getState().clearAll();
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
});
afterEach(cleanup);

describe("point 3 — the subagents panel folds to one line, and the fold is remembered", () => {
  it("THE CASE: one click folds the whole panel to a counted line", async () => {
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    await screen.findByTestId("subagents-panel");
    fireEvent.click(screen.getByTestId("subagents-fold"));
    await waitFor(() => expect(screen.queryByTestId("subagents-panel")).toBeNull());
    const line = screen.getByTestId("subagent-strip-collapsed");
    expect(line.textContent).toMatch(/Subagents/);
    // T1829: the collapsed line keeps the control that opens it, in words.
    expect(line.textContent).toMatch(/Show/);
    expect(line.textContent).not.toMatch(/running/); // B585 (24b): a zero count is not drawn
    expect(line.textContent).toMatch(/3 done/);
  });

  // T1829 (owner s849): the fold is remembered PER PANE (its session id), not app-wide.
  it("the fold is persisted per pane, so a restart opens each pane where he left it", async () => {
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    await screen.findByTestId("subagents-panel");
    fireEvent.click(screen.getByTestId("subagents-fold"));
    await waitFor(() =>
      expect(
        JSON.parse(window.localStorage.getItem("claude-launcher:subagents-collapsed-by-session") ?? "{}"),
      ).toMatchObject({ s1: true }),
    );
    cleanup();
    // Another pane is untouched by it.
    render(<SubagentStrip messages={[]} sessionId="s2" />);
    await screen.findByTestId("subagents-panel");
  });

  it("and it opens again from the same control", async () => {
    useSubagentPanelStore.setState({ collapsedBySession: {} });
    useMessageStyleStore.setState({ subagentsCollapsed: true });
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    fireEvent.click(await screen.findByTestId("subagents-fold"));
    await screen.findByTestId("subagents-panel");
  });
});

const tab: Tab = {
  tabId: "tab-1",
  agentId: "worker",
  label: "worker",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/w", agent_id: "worker" } as Tab["session"],
};

describe("point 4 — the UNANSWERED pin is gone", () => {
  it("THE CASE: nothing pins a question above the input any more", () => {
    render(<PaneInput tab={tab} />);
    expect(screen.queryByTestId("unanswered-questions")).toBeNull();
    expect(screen.queryByText(/unanswered/i)).toBeNull();
  });
});

describe("point 5 — the empty composer does not keep a height measured at another width", () => {
  it("THE CASE: a width change re-fits the box instead of waiting for a keystroke", () => {
    const observers: Array<(entries: unknown[]) => void> = [];
    class FakeRO {
      constructor(private cb: (entries: unknown[]) => void) {
        observers.push(cb);
      }
      observe() {}
      disconnect() {}
    }
    const previous = globalThis.ResizeObserver;
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeRO as unknown;
    try {
      render(<PaneInput tab={tab} />);
      const box = screen.getByRole("textbox") as HTMLTextAreaElement;
      // The stale state: a height written while the pane had a different width (jsdom computes no
      // layout, so the number is a stand-in for "three lines").
      box.style.height = "84px";
      expect(observers.length).toBeGreaterThan(0);
      // More than one effect in this pane may observe something; the fit is the one that
      // reacts to a width, so every registered observer is nudged with the new width.
      for (const cb of observers) cb([{ contentRect: { width: 640 } }]);
      // Re-measured, not kept: jsdom reports scrollHeight 0, so the point is that the stale 84px
      // is gone.
      expect(box.style.height).toBe(`${box.scrollHeight}px`);
      expect(box.style.height).not.toBe("84px");
    } finally {
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver = previous;
    }
  });
});
