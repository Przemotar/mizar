// @vitest-environment jsdom
//
// B254 (owner 2026-10-19, a 440 px pane: "why is there so much text? it makes a terrible mess in this
// window"; the maintainer's pick: one muted line + an (i)): the pickers' head is ONE line, the explanations sit
// in the (i) tooltip, and the way back to Claude Code's setting stays on that line.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ProjectPickLine } from "../pane-input/ProjectPickLine";
import { pickScope } from "@/lib/new-session-intent";
import { usePaneActivityStore } from "@/stores/paneActivityStore";

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const LIVE = { tabId: "t1", overrides: {}, status: "ready" as const, session: { session_id: "s1" } };

describe("B254 the picker head is one line", () => {
  it("with a remembered pick: the pick, the (i) with every explanation, the way back - no paragraphs", () => {
    window.localStorage.setItem("cl.projectPick.v1", JSON.stringify({ alpha: { effort: "high" } }));
    const { container } = render(
      <ProjectPickLine agentId="alpha" scope="Applies now, to this session" info={["Long note one.", "Long note two."]} />,
    );
    const line = screen.getByTestId("project-pick-line");
    expect(line.textContent).toContain("high");
    expect(line.textContent).toContain("remembered here");
    expect(line.textContent).not.toContain("Long note");
    const tip = screen.getByTestId("pick-info").getAttribute("title") ?? "";
    expect(tip).toContain("Long note one.");
    expect(tip).toContain("Long note two.");
    expect(tip).toContain("New sessions in this project start on high");
    expect(screen.getByTestId("project-pick-forget")).toBeTruthy();
    expect(container.querySelectorAll("p")).toHaveLength(0);
  });

  it("with nothing remembered: what a pick does here, in a few words, and no button", () => {
    render(<ProjectPickLine agentId="alpha" scope="Restarts this session" info={["Why."]} />);
    expect(screen.getByTestId("project-pick-line").textContent).toBe("Restarts this session");
    expect(screen.queryByTestId("project-pick-forget")).toBeNull();
  });

  it("the scope's short form is a few words; the full note says the global default is put back (B255)", () => {
    // B542: a live session applies it now even before its first message (no restart)
    usePaneActivityStore.setState({ byTab: {} } as never);
    const s = pickScope(LIVE as never, "model");
    expect(s.short.split(" ").length).toBeLessThanOrEqual(6);
    expect(s.note).toContain("puts that default back at once");
    expect(s.note).not.toContain("also saves it as its user-wide default)");
  });
});
