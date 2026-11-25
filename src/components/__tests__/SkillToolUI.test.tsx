// @vitest-environment jsdom
//
// Component test for SkillToolUI (#2/#16, session 226/234) — the compact skill chip
// that replaced the full-window inline SKILL.md body. Verifies name resolution,
// the hasBody gating (#16: no body → disabled chip, no popup button), and the
// panel/popup CustomEvent wiring (#2).

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { SkillToolUI } from "../claude/tools/SkillToolUI";

afterEach(cleanup);

describe("SkillToolUI", () => {
  it("renders the skill name from input.skill", () => {
    render(<SkillToolUI input={{ skill: "non-stop-mode" }} skillBody="body" />);
    expect(screen.getByText("non-stop-mode")).toBeTruthy();
  });

  it("falls back to parsing 'Launching skill: X' from the result", () => {
    render(<SkillToolUI input={{}} result={{ content: "Launching skill: brainstorming", isError: false }} skillBody="b" />);
    expect(screen.getByText("brainstorming")).toBeTruthy();
  });

  it("uses 'skill' as a last-resort name", () => {
    render(<SkillToolUI input={{}} />);
    expect(screen.getByText("skill")).toBeTruthy();
  });

  it("#16 gating: no body → chip disabled, no popup button", () => {
    render(<SkillToolUI input={{ skill: "x" }} />);
    const chip = screen.getByTitle(/Skill is loading/);
    expect((chip as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByLabelText("Open in popup")).toBeNull();
  });

  it("#2 wiring: with body, chip opens side panel + ⛶ opens popup via CustomEvents", () => {
    const panelSpy = vi.fn();
    const popupSpy = vi.fn();
    window.addEventListener("lc-open-skill-preview", panelSpy as EventListener);
    window.addEventListener("lc-open-skill-popup", popupSpy as EventListener);

    render(<SkillToolUI input={{ skill: "non-stop-mode" }} skillBody="THE BODY" />);

    fireEvent.click(screen.getByTitle(/Preview skill/));
    fireEvent.click(screen.getByLabelText("Open in popup"));

    expect(panelSpy).toHaveBeenCalledOnce();
    expect(popupSpy).toHaveBeenCalledOnce();
    const detail = (panelSpy.mock.calls[0][0] as CustomEvent).detail;
    expect(detail).toEqual({ name: "non-stop-mode", body: "THE BODY" });

    window.removeEventListener("lc-open-skill-preview", panelSpy as EventListener);
    window.removeEventListener("lc-open-skill-popup", popupSpy as EventListener);
  });
});
