// @vitest-environment jsdom
//
// B321 (from the B316 builders, 2026-10-23): the pane header's crumb printed the agent id ("alpha")
// beside a badge built from the tab's label ("AD" for "Alpha Desk"), and a session with no title of
// its own printed the label again as its title: "AD alpha / Alpha Desk". The crumb prints the
// label (what the left panel's session row prints), once.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { PaneHeader } from "../pane/PaneHeader";
import type { Tab } from "@/stores/tabsStore";

afterEach(cleanup);

const TAB: Tab = {
  tabId: "tab-1",
  agentId: "alpha",
  label: "Alpha Desk",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/mock/alpha", agent_id: "alpha" } as Tab["session"],
};

function crumb(tab: Tab) {
  const { container } = render(
    <PaneHeader
      tab={tab}
      agent={{ id: "alpha", label: "Alpha Desk" } as never}
      attention={{ kind: "quiet", ageMs: null, word: "", label: "", title: "" }}
      notifyEnabled={false}
      onDetach={vi.fn()}
      onClose={vi.fn()}
      onToggleNotify={vi.fn()}
      onChipClick={vi.fn()}
    />,
  );
  return {
    badge: container.querySelector("[data-testid='pane-agent-badge']")?.textContent,
    agent: container.querySelector(".lc-pane-header .agent")?.textContent,
    title: container.querySelector(".lc-pane-header .session-title")?.textContent,
  };
}

describe("B321 - the crumb prints the label, once", () => {
  it("a label that is not the id: the crumb reads the label beside its initials", () => {
    expect(crumb(TAB)).toEqual({ badge: "AD", agent: "Alpha Desk", title: "new session" });
  });
  it("a session with a title of its own shows it after the label", () => {
    expect(crumb({ ...TAB, sessionTitle: "Fix the importer" })).toEqual({ badge: "AD", agent: "Alpha Desk", title: "Fix the importer" });
  });
  it("a title that is the label or the id is no title of its own", () => {
    expect(crumb({ ...TAB, sessionTitle: "Alpha Desk" }).title).toBe("new session");
    expect(crumb({ ...TAB, sessionTitle: "alpha" }).title).toBe("new session");
  });
  it("an empty label falls back to the id", () => {
    expect(crumb({ ...TAB, label: " " }).agent).toBe("alpha");
  });
});
