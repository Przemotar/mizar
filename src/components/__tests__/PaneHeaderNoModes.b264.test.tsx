// @vitest-environment jsdom
//
// B264 (owner 2026-10-21): the Normal / Debug usage mode is gone, not switched off (B128 hid it).
// No mode control in the header or the pane's menu at any width, and "View settings…" holds only
// the pane's own sounds and alerts (B72), none of the mode's feature checkboxes.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { PaneHeader } from "../pane/PaneHeader";
import type { Tab } from "@/stores/tabsStore";

const TAB: Tab = {
  tabId: "tab-1",
  agentId: "api",
  label: "pricing.py and README.md",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/tmp", agent_id: "api" } as Tab["session"],
};

afterEach(cleanup);

function renderHeader() {
  return render(
    <PaneHeader
      tab={TAB}
      agent={{ id: "api" } as never}
      cliOptions={null}
      attention={{ kind: "quiet", ageMs: null, word: "", label: "", title: "" }}
      notifyEnabled={false}
      onDetach={vi.fn()}
      onClose={vi.fn()}
      onToggleSolo={vi.fn()}
      onMinimize={vi.fn()}
      onToggleNotify={vi.fn()}
    />,
  );
}

async function openMenu() {
  fireEvent.keyDown(document.querySelector("[title='More actions']") as HTMLElement, { key: "Enter" });
  return waitFor(() => {
    const items = screen.getAllByRole("menuitem");
    expect(items.length).toBeGreaterThan(1);
    return items;
  });
}

describe("B264 - no Normal / Debug usage mode", () => {
  it("no mode control in the header and no View radio rows in the menu", async () => {
    renderHeader();
    expect(screen.queryByTestId("mode-normal")).toBeNull();
    expect(screen.queryByTestId("mode-debug")).toBeNull();
    expect(screen.queryByTestId("mode-compact")).toBeNull();
    await openMenu();
    expect(screen.queryAllByRole("menuitemradio")).toHaveLength(0);
    expect(document.body.textContent).not.toContain("Debug usage");
  });

  it("View settings holds the pane's sounds and alerts and nothing of the old mode", async () => {
    renderHeader();
    const items = await openMenu();
    fireEvent.click(items.find((i) => i.textContent?.includes("View settings"))!);
    const pop = await screen.findByTestId("view-settings-popover");
    expect(pop.textContent).toContain("Sounds and alerts");
    expect(pop.querySelectorAll("input[type='checkbox']")).toHaveLength(1);
    expect(pop.textContent).not.toMatch(/Features of|Action cards|Tokens per step/);
  });
});
