// @vitest-environment jsdom
//
// T1809 (report: clicking a subagent should open it over the whole session window, not as a
// collapsed strip at the bottom). His screenshot: the subagent transcript opened as a ~150 px band at
// the bottom of the pane, the main conversation keeping the space above.
//
// Root cause (not fixed by T1784, which is in his build 37939fb2c7): the overlay is `position:
// absolute; inset: 0` and is rendered from the subagent panel, inside the pinned strip under the
// conversation. T1769 point 8 made that strip `position: relative` (the jump-to-end anchor), so the
// overlay's containing block became the STRIP.
//
// FAILS BEFORE: the overlay's parent was the strip, not the pane's conversation slot.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("@/components/claude/Messages", () => ({ Messages: () => <div data-testid="messages-stub" /> }));
vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentTranscript: vi.fn(() => new Promise(() => {})),
  listSubagents: vi.fn(async () => []),
}));

import { SubagentViewerOverlay, type SubagentTarget } from "@/components/claude/SubagentViewer";

afterEach(cleanup);

const TARGET: SubagentTarget = {
  parentSessionId: "p",
  agentId: "a1",
  title: "Part 2: prefs, agents, rituals, engine",
  state: "running",
};

describe("T1809 - the subagent view takes the whole session view", () => {
  it("THE CASE: opened from the pinned strip, it mounts in the pane's conversation slot", () => {
    render(
      <div className="lc-pane-main">
        <div className="lc-pane-body" data-testid="pane-body" style={{ position: "relative" }}>
          <div data-testid="conversation" />
          {/* StreamView's pinned strip under the conversation - positioned since T1769 point 8. */}
          <div data-testid="pinned-strip" style={{ position: "relative" }}>
            <SubagentViewerOverlay target={TARGET} onClose={vi.fn()} />
          </div>
        </div>
      </div>,
    );
    const viewer = screen.getByTestId("subagent-viewer");
    expect(viewer.parentElement).toBe(screen.getByTestId("pane-body"));
    expect(screen.getByTestId("pinned-strip").contains(viewer)).toBe(false);
    // It covers the slot: absolute, all four edges, above the conversation.
    expect(viewer.style.position).toBe("absolute");
    expect(viewer.style.inset).toBe("0px");
    // The read-only breadcrumb with "back to main session" sits at its top.
    expect(viewer.firstElementChild?.getAttribute("data-testid")).toBe("subagent-breadcrumb");
  });

  it("outside a pane (no conversation slot) it renders in place, as before", () => {
    render(
      <div data-testid="host">
        <SubagentViewerOverlay target={TARGET} onClose={vi.fn()} />
      </div>,
    );
    expect(screen.getByTestId("subagent-viewer").parentElement).toBe(screen.getByTestId("host"));
  });
});
