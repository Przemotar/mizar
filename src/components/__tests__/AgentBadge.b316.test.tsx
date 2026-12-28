// @vitest-environment jsdom
//
// B316 (Mac QA run 2026-10-23, CC 2.1.309): one session showed two different initials - the pane
// header read them from the agent id, the left panel's session row from the tab's label (the
// project's display name). FAILS BEFORE: "GR" on the header, "BF" in the panel.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, within } from "@testing-library/react";
import { PaneHeader } from "../pane/PaneHeader";
import { SessionList } from "../sidebar/SessionList";
import { useSessionList } from "@/lib/session-list";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

afterEach(cleanup);

const TAB: Tab = {
  tabId: "tab-1",
  agentId: "gamma-relay",
  label: "beta four",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/mock/gamma", agent_id: "gamma-relay" } as Tab["session"],
};

describe("B316 - one session, one set of initials", () => {
  it("the header badge and the panel row badge read the same letters", () => {
    const header = render(
      <PaneHeader
        tab={TAB}
        agent={{ id: "gamma-relay", label: "beta four" } as never}
        attention={{ kind: "quiet", ageMs: null, word: "", label: "", title: "" }}
        notifyEnabled={false}
        onDetach={vi.fn()}
        onClose={vi.fn()}
        onToggleNotify={vi.fn()}
        onChipClick={vi.fn()}
      />,
    );
    const onHeader = within(header.container).getByTestId("pane-agent-badge").textContent;
    useTabsStore.setState({ tabs: [TAB] });
    const List = () => <SessionList list={useSessionList()} />;
    const row = render(<List />);
    const onRow = row.container.querySelector(".lc-row-sign")?.textContent;
    expect(onHeader).toBe("BF");
    expect(onRow).toBe(onHeader);
  });
});
