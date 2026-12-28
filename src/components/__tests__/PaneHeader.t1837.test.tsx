// @vitest-environment jsdom
//
// T1837 (owner s849 13:12 / 13:14 / 13:22): the minimal pane header. Always visible on the right:
// [–] minimize · [↗] pop out · [⤢] full window · [⋯] · [×]. The ⋯ menu opens with what left the
// header (B72 renamed them: View settings - the mode's ⚙ -, Terminal; the right panel became its own
// rows). The Normal / Debug toggle stays as it is for now (T1838 replaces it), without its own ⚙.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { PaneHeader } from "../pane/PaneHeader";
import type { Tab } from "@/stores/tabsStore";

const TAB: Tab = {
  tabId: "tab-1",
  agentId: "testagent",
  label: "My Session",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/tmp", agent_id: "testagent" } as Tab["session"],
};

function renderHeader(spies: Record<string, () => void> = {}) {
  return render(
    <PaneHeader
      tab={TAB}
      agent={{ id: "testagent" } as never}
      cliOptions={null}
      attention={{ kind: "quiet", ageMs: null, word: "", label: "", title: "" }}
      notifyEnabled={false}
      onDetach={spies.detach ?? vi.fn()}
      onClose={vi.fn()}
      onToggleSolo={spies.solo ?? vi.fn()}
      onMinimize={vi.fn()}
      onToggleNotify={vi.fn()}
      onOpenTerminal={spies.raw ?? vi.fn()}
    />,
  );
}

afterEach(cleanup);

describe("T1837 - the header's always-visible controls", () => {
  it("minimize, pop out, full window, ⋯ and close are on the header; right panel and ⚙ are not", () => {
    renderHeader();
    expect(screen.getByTestId("pane-minimize")).toBeTruthy();
    expect(screen.getByTestId("pane-popout")).toBeTruthy();
    expect(screen.getByTestId("pane-fullwindow")).toBeTruthy();
    expect(document.querySelector("[title='More actions']")).toBeTruthy();
    expect(document.querySelector("[aria-label='Close session']")).toBeTruthy();
    expect(document.querySelector("[title='Toggle right panel']")).toBeNull();
    // the order on the row
    const row = document.querySelector(".lc-pane-header-row1")!;
    const order = [...row.querySelectorAll("[data-testid='pane-minimize'],[data-testid='pane-popout'],[data-testid='pane-fullwindow'],[title='More actions'],[aria-label='Close session']")].map(
      (e) => e.getAttribute("data-testid") ?? e.getAttribute("title"),
    );
    expect(order).toEqual(["pane-minimize", "pane-popout", "pane-fullwindow", "More actions", "Close the pane"]);
  });

  it("pop out and full window are real buttons wired to detach and solo", () => {
    const detach = vi.fn();
    const solo = vi.fn();
    renderHeader({ detach, solo });
    fireEvent.click(screen.getByRole("button", { name: "Pop out to a separate window" }));
    fireEvent.click(screen.getByRole("button", { name: "Full window" }));
    expect(detach).toHaveBeenCalled();
    expect(solo).toHaveBeenCalled();
  });
});

describe("T1837 - the ⋯ menu", () => {
  it("B72: View settings opens the mode popover; nothing that moved to the bar is listed", async () => {
    renderHeader();
    const trigger = document.querySelector("[title='More actions']") as HTMLElement;
    fireEvent.keyDown(trigger, { key: "Enter" });
    const items = await waitFor(() => {
      const list = screen.getAllByRole("menuitem");
      expect(list.length).toBeGreaterThan(1);
      return list;
    });
    expect(items.some((i) => /Maximize|Detach/.test(i.textContent ?? ""))).toBe(false);
    fireEvent.click(items.find((i) => i.textContent === "View settings…")!);
    await waitFor(() => expect(screen.getByTestId("view-settings-popover")).toBeTruthy());
  });
});
