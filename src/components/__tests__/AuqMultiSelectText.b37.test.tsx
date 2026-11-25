// @vitest-environment jsdom
//
// B37 (owner report 2026-09-30): "why is there no way to add my own text to a multi-select
// question?" The card showed a hint instead (claude's external editor, go to the Raw terminal).
// Measured on 2.1.285, the row takes typed text inline - so the card offers the same field as a
// single-select question, and the text goes to the driver as a free-text answer.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import type { AuqMenu } from "@/lib/pty-auq";

afterEach(cleanup);

const MENU: AuqMenu = {
  header: "Which fruits?",
  options: [
    { index: 1, label: "Apple", desc: "Crunchy", selected: true, checked: false },
    { index: 2, label: "Banana", desc: "Sweet", selected: false, checked: false },
    { index: 3, label: "Type something", selected: false, checked: false },
    { index: 4, label: "Chat about this", selected: false },
  ],
  tabTitles: null,
  multiSelect: true,
};

describe("B37 multi-select own answer", () => {
  it("the Type something row is a field; Enter hands the text to the driver", () => {
    const onSubmitText = vi.fn();
    render(<PtyAuqPrompt menu={MENU} onSelect={vi.fn()} onSubmitText={onSubmitText} onSubmit={vi.fn()} />);
    expect(screen.queryByText(/external editor/)).toBeNull();
    const field = screen.getByPlaceholderText(/Enter adds it, ticked/);
    fireEvent.change(field, { target: { value: "Mango" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmitText).toHaveBeenCalledWith(2, "Mango");
  });

  it("the field's button says Add, not Send - the question stays open for Confirm", () => {
    render(<PtyAuqPrompt menu={MENU} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText(/Your own answer/), { target: { value: "Mango" } });
    expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
  });
});
