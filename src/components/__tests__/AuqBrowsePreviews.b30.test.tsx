// @vitest-environment jsdom
//
// B30 (owner 2026-09-30, screenshot): a question with previews could not be browsed. A click
// answered at once, and his arrows moved Claude Code's cursor while the card stayed on row 1 and
// said "(this option has no preview)" - the card and the terminal had two cursors. Now: one cursor
// (the card moves Claude Code's with onMove, and follows it when the terminal moves it), the first
// click looks, the second click or Enter chooses, and a preview once seen stays.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import type { AuqMenu } from "@/lib/pty-auq";

afterEach(cleanup);

/** The menu as the SCREEN parse gives it: only the row under Claude Code's cursor has a preview. */
function screenMenu(caret: number): AuqMenu {
  const previews = ["USAGE figures + bars", "USAGE compact", "(artifact)"];
  return {
    header: "Which /usage card layout?",
    tabTitles: null,
    multiSelect: false,
    options: ["A: figures + bars", "B: compact", "C: on a page", "Chat about this"].map((label, i) => ({
      index: i + 1,
      label,
      selected: i === caret,
      ...(i === caret && i < 3 ? { preview: previews[i] } : {}),
    })),
  } as AuqMenu;
}

function setup(caret = 0) {
  const props = { onSelect: vi.fn(), onSubmitText: vi.fn(), onSubmit: vi.fn(), onMove: vi.fn() };
  const view = render(<PtyAuqPrompt menu={screenMenu(caret)} {...props} />);
  const rows = () => screen.getAllByTestId("pty-auq-option");
  const preview = () => screen.getByTestId("pty-auq-preview").textContent;
  return { props, view, rows, preview };
}

describe("B30 - browse a preview question before answering", () => {
  it("the first click looks: Claude Code's cursor is moved there and nothing is answered", () => {
    const { props, rows } = setup();
    fireEvent.click(rows()[1]!);
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(props.onMove).toHaveBeenCalledWith(1);
    expect(rows()[1]!.getAttribute("data-focus")).toBe("1");
  });

  it("the preview follows once the terminal shows the row; a second click chooses it", () => {
    const { props, view, rows, preview } = setup();
    fireEvent.click(rows()[1]!);
    view.rerender(<PtyAuqPrompt menu={screenMenu(1)} {...props} />);
    expect(preview()).toContain("USAGE compact");
    fireEvent.click(rows()[1]!);
    expect(props.onSelect).toHaveBeenCalledWith(1);
  });

  it("arrows move the one cursor, Enter chooses the focused row", () => {
    const { props, rows } = setup();
    const card = screen.getByTestId("pty-auq-card");
    fireEvent.keyDown(card, { key: "ArrowDown" });
    expect(rows()[1]!.getAttribute("data-focus")).toBe("1");
    expect(props.onMove).toHaveBeenLastCalledWith(1);
    fireEvent.keyDown(card, { key: "Enter" });
    expect(props.onSelect).toHaveBeenCalledWith(1);
  });

  it("THE CASE: the cursor moved in the terminal - the card follows, never 'no preview' on a stale row", () => {
    const { props, view, rows, preview } = setup();
    view.rerender(<PtyAuqPrompt menu={screenMenu(1)} {...props} />);
    expect(rows()[1]!.getAttribute("data-focus")).toBe("1");
    expect(preview()).toContain("USAGE compact");
    expect(props.onMove).not.toHaveBeenCalled();
  });

  it("a preview once seen stays when the row is looked at again", () => {
    const { props, view, rows, preview } = setup();
    fireEvent.click(rows()[1]!);
    view.rerender(<PtyAuqPrompt menu={screenMenu(1)} {...props} />);
    fireEvent.click(rows()[0]!);
    // The terminal has not repainted yet: row A has no preview in THIS menu, the card still has it.
    expect(preview()).toContain("USAGE figures + bars");
  });

  it("a question without previews keeps the one-click answer", () => {
    const onSelect = vi.fn();
    const menu = { ...screenMenu(0), options: screenMenu(0).options.map(({ preview: _p, ...o }) => o) } as AuqMenu;
    render(<PtyAuqPrompt menu={menu} onSelect={onSelect} onSubmitText={vi.fn()} onSubmit={vi.fn()} onMove={vi.fn()} />);
    fireEvent.click(screen.getAllByTestId("pty-auq-option")[1]!);
    expect(onSelect).toHaveBeenCalledWith(1);
  });
});
