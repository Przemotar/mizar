// @vitest-environment jsdom
//
// Covers PaneHeader's render — the per-pane header crumb (the tab's label, B321) + the permission/
// effort controls' current values. Render-only (updateOverrides store + dispatchEvent,
// no mount tauri call); the Radix dropdowns surface their value in the trigger.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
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

function renderHeader(overrides: Partial<Tab["overrides"]> = {}) {
  return render(
    <PaneHeader
      tab={{ ...TAB, overrides }}
      agent={{ id: "testagent" } as never}
      cliOptions={null}
      attention={{ kind: "quiet", ageMs: null, word: "", label: "", title: "" }}
      notifyEnabled={false}
      onDetach={vi.fn()}
      onClose={vi.fn()}
      onToggleNotify={vi.fn()}
      onChipClick={vi.fn()}
    />,
  );
}

afterEach(cleanup);

describe("PaneHeader (per-pane header render — T630 coverage)", () => {
  // B321: the crumb prints the tab's label (the project's display name), not the agent id; a
  // session with no title of its own reads "new session", not the label twice.
  it("renders the label crumb", () => {
    const { container } = renderHeader();
    expect(container.querySelector(".lc-pane-header .agent")?.textContent).toBe("My Session");
    expect(screen.queryByText("testagent")).toBeNull();
    expect(container.querySelector(".lc-pane-header .session-title")?.textContent).toBe("new session");
  });

  it("renders the editable session title", () => {
    render(
      <PaneHeader
        tab={{ ...TAB, sessionTitle: "Fix the importer" }}
        agent={{ id: "testagent" } as never}
        cliOptions={null}
        attention={{ kind: "quiet", ageMs: null, word: "", label: "", title: "" }}
        notifyEnabled={false}
        onDetach={vi.fn()}
        onClose={vi.fn()}
        onToggleNotify={vi.fn()}
        onChipClick={vi.fn()}
      />,
    );
    expect(screen.getByText("Fix the importer")).toBeTruthy();
  });

  // s825 F7: the ✕ must stay on the guarded close prop (PaneShell binds it to
  // `closeTabWithConfirm`) — it must never grow its own raw `closeTab` call.
  it("the ✕ control invokes the onClose prop (the guarded close path)", () => {
    const onClose = vi.fn();
    render(
      <PaneHeader
        tab={TAB}
        agent={{ id: "testagent" } as never}
        cliOptions={null}
        attention={{ kind: "quiet", ageMs: null, word: "", label: "", title: "" }}
        notifyEnabled={false}
        onDetach={vi.fn()}
        onClose={onClose}
        onToggleNotify={vi.fn()}
        onChipClick={vi.fn()}
      />,
    );
    const close = document.querySelector("[aria-label='Close session']") as HTMLElement;
    expect(close).toBeTruthy();
    close.click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
