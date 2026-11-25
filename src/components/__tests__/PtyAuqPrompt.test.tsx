// @vitest-environment jsdom
//
// Covers PtyAuqPrompt — the custom UI that surfaces claude's AskUserQuestion TUI menu
// on the off-`-p` PTY transport (T617 M3). Controlled component (menu + callbacks, no
// tauri): renders the question + options, a preset click drives onSelect, a free-text
// option opens an inline input instead.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";

afterEach(cleanup);

function menu(extra: Record<string, unknown> = {}) {
  return {
    header: "Which approach?",
    options: [
      { index: 1, label: "Alpha" },
      { index: 2, label: "Beta" },
      { index: 3, label: "Other (type something)" },
    ],
    ...extra,
  } as never;
}

describe("PtyAuqPrompt (PTY AskUserQuestion UI — T630/T617)", () => {
  it("renders the question header and option labels", () => {
    render(<PtyAuqPrompt menu={menu()} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByText("Which approach?")).toBeTruthy();
    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(screen.getByText("Beta")).toBeTruthy();
  });

  it("clicking a preset option drives onSelect at its position", () => {
    const onSelect = vi.fn();
    render(<PtyAuqPrompt menu={menu()} onSelect={onSelect} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByText("Beta"));
    expect(onSelect).toHaveBeenCalledWith(1); // 0-based position of the 2nd option
  });

  it("a free-text option is an inline input on screen, and typing in it selects nothing", () => {
    // R49 layout A (owner 2026-09-30): the own-answer row IS its field - no click to open it.
    const onSelect = vi.fn();
    const onSubmitText = vi.fn();
    render(
      <PtyAuqPrompt menu={menu()} onSelect={onSelect} onSubmitText={onSubmitText} onSubmit={vi.fn()} />,
    );
    const field = screen.getByPlaceholderText(/Your own answer/);
    fireEvent.change(field, { target: { value: "Gamma" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSelect).not.toHaveBeenCalled();
    expect(onSubmitText).toHaveBeenCalledWith(2, "Gamma");
  });
});
