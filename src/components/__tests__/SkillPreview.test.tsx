// @vitest-environment jsdom
//
// Component test for the skill preview surfaces (#2, session 226/234) — the side
// panel + popup that render the SKILL.md body (replacing the giant inline
// message). Completes the #2 de-risk loop (SkillToolUI dispatches → these render).

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { SkillPreviewPanel, SkillPopupModal, DebugDocPanel } from "../files/SkillPreview";

vi.mock("../claude/Markdown", () => ({ Markdown: ({ children }: { children: string }) => <div data-testid="md">{children}</div> }));

afterEach(cleanup);

const data = { name: "non-stop-mode", body: "# Skill body\ncontents" };

describe("SkillPreviewPanel", () => {
  it("renders the skill name + body and closes via the button", () => {
    const onClose = vi.fn();
    render(<SkillPreviewPanel data={data} onClose={onClose} />);
    expect(screen.getByText("non-stop-mode")).toBeTruthy();
    expect(screen.getByTestId("md").textContent).toContain("contents");
    fireEvent.click(screen.getByLabelText("Close skill preview"));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("SkillPopupModal", () => {
  it("renders body, closes on Esc and on backdrop click but not on inner click", () => {
    const onClose = vi.fn();
    render(<SkillPopupModal data={data} onClose={onClose} />);
    expect(screen.getByText("non-stop-mode")).toBeTruthy();

    // inner click should NOT close
    fireEvent.click(screen.getByTestId("md"));
    expect(onClose).not.toHaveBeenCalled();

    // Esc closes
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();

    // backdrop click closes. T1792: role="dialog" now sits on the PANEL (where ARIA says it
    // belongs); the backdrop is the shell's "dialog-backdrop" element.
    onClose.mockClear();
    fireEvent.click(screen.getByTestId("dialog-backdrop"));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

// T1770 F4 (s846 10:50): the debug attachment preview pane must allow text selection and offer a
// copy button for the raw body.
describe("DebugDocPanel", () => {
  it("allows text selection on the body and copies the raw text via the header button", () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    const onClose = vi.fn();
    render(<DebugDocPanel data={data} onClose={onClose} />);
    const body = screen.getByTestId("md").parentElement as HTMLElement;
    expect(body.style.userSelect).toBe("text");
    fireEvent.click(screen.getByTestId("doc-copy"));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(data.body);
  });
});
