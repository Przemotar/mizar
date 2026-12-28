// @vitest-environment jsdom
// A key on the sign-in card does what the user sees: a button takes its own Enter, a folded card answers nothing, a new list
// of methods starts where Claude Code's cursor is, a digit answers, and nothing goes twice while one is on its way.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LoginCard } from "../LoginCard";
import type { AuqMenu } from "@/lib/pty-auq";

afterEach(cleanup);
const list = (labels: string[]): AuqMenu => ({ header: "Select login method", source: "login", login: { step: "method" }, multiSelect: false, tabTitles: null, options: labels.map((label, i) => ({ index: i + 1, label, selected: i === 0 })) }) as unknown as AuqMenu;
const spies = () => ({ onSignIn: vi.fn(), onPick: vi.fn(), onSubmitCode: vi.fn(), onCancel: vi.fn() });
const card = () => screen.getByTestId("login-card");

describe("B911 - the keys of the sign-in card", () => {
  it("Enter on a button of the card picks no method", () => {
    const s = spies();
    render(<LoginCard menu={list(["Claude account", "Console"])} signedOut={null} {...s} />);
    fireEvent.keyDown(screen.getByTestId("login-cancel"), { key: "Enter" });
    fireEvent.keyDown(screen.getByTestId("pty-auq-fold"), { key: "Enter" });
    expect(s.onPick).not.toHaveBeenCalled();
  });

  it("folded, no key answers and Enter brings it back", () => {
    const s = spies();
    render(<LoginCard menu={list(["Claude account", "Console"])} signedOut={null} {...s} />);
    fireEvent.click(screen.getByTestId("pty-auq-fold"));
    for (const key of ["2", "ArrowDown", "Escape", "Enter"]) fireEvent.keyDown(card(), { key });
    expect([s.onPick, s.onCancel, s.onSignIn].flatMap((f) => f.mock.calls)).toEqual([]);
    expect(card().dataset.collapsed).toBe("0");
  });

  it("the next list starts at Claude Code's own row, and a digit answers", () => {
    const s = spies();
    const { rerender } = render(<LoginCard menu={list(["a", "b", "c"])} signedOut={null} {...s} />);
    fireEvent.keyDown(card(), { key: "ArrowDown" });
    rerender(<LoginCard menu={list(["d", "e"])} signedOut={null} {...s} />);
    fireEvent.keyDown(card(), { key: "Enter" });
    fireEvent.keyDown(card(), { key: "2" });
    expect(s.onPick.mock.calls).toEqual([[0], [1]]);
  });

  it("while one is on its way nothing goes again", () => {
    const s = spies();
    render(<LoginCard menu={null} signedOut={{ text: "Login expired" } as never} busy {...s} />);
    fireEvent.keyDown(card(), { key: "Enter" });
    expect(s.onSignIn).not.toHaveBeenCalled();
  });
});
