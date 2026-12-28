// @vitest-environment jsdom
//
// MZ-4 2b (the scorecard's S2 / S9 / S7, docs/scorecard/time-split.md): a newcomer looks for a
// project's past sessions on the pane header's chevron and on the project's right-click menu; both
// did nothing. Now both open the project's /resume picker, and a pick opens beside (no pane closed).

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ProjectRowMenu } from "@/components/sidebar/ProjectRowMenu";
import { PaneHeader } from "../pane/PaneHeader";
import type { Tab } from "@/stores/tabsStore";

afterEach(cleanup);

describe("MZ-4 2b: the project's past sessions are one click away", () => {
  it("the project's menu offers Past sessions… and closes before it runs", () => {
    const onPast = vi.fn();
    const onClose = vi.fn();
    render(
      <ProjectRowMenu x={10} y={10} projectId="alpha" label="alpha" onRemove={() => {}} onSettings={() => {}} onPastSessions={onPast} onClose={onClose} />,
    );
    fireEvent.click(screen.getByTestId("project-menu-past-sessions"));
    expect(onClose).toHaveBeenCalled();
    expect(onPast).toHaveBeenCalledTimes(1);
  });
});

const TAB: Tab = {
  tabId: "tab-1",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/mock/alpha", agent_id: "alpha" } as Tab["session"],
};

describe("MZ-4 2b: the pane header's chevron", () => {
  it("opens the project's past sessions without naming a pane to close", () => {
    const seen: unknown[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener("lc-open-resume-picker", on);
    render(
      <PaneHeader
        tab={TAB}
        agent={{ id: "alpha", label: "alpha" } as never}
        attention={{ kind: "quiet", ageMs: null, word: "", label: "", title: "" }}
        notifyEnabled={false}
        onDetach={vi.fn()}
        onClose={vi.fn()}
        onToggleNotify={vi.fn()}
        onChipClick={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Past sessions of alpha" }));
    window.removeEventListener("lc-open-resume-picker", on);
    expect(seen).toEqual([{ agentId: "alpha" }]);
  });
});
