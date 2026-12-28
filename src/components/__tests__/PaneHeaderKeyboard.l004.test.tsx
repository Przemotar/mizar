// @vitest-environment jsdom
//
// L004 finding 19 (audit s853): the pane's Close and More-actions controls were spans - no Tab stop,
// no accessible name. Every header control is a named button now.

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

afterEach(cleanup);

describe("L004: the pane header is keyboard reachable", { timeout: 20000 }, () => {
  it("Close and More actions are named buttons", () => {
    const onClose = vi.fn();
    render(
      <PaneHeader
        tab={TAB}
        agent={{ id: "testagent" } as never}
        cliOptions={null}
        attention={{ kind: "quiet", ageMs: null, word: "", label: "", title: "" }}
        notifyEnabled
        onDetach={vi.fn()}
        onClose={onClose}
        onToggleSolo={vi.fn()}
        onMinimize={vi.fn()}
        onToggleNotify={vi.fn()}
      />,
    );
    const close = screen.getByRole("button", { name: "Close session" });
    const more = screen.getByRole("button", { name: "More actions" });
    expect(close.tabIndex).toBe(0);
    expect(more.tabIndex).toBe(0);
    close.click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
