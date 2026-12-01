// @vitest-environment jsdom
//
// T1840 (owner s849 13:29): "when I have an AskUserQuestion open I cannot scroll up and see what the
// last message said". His screenshot: the WAITING FOR YOUR CHOICE card filled the pane; the message
// the question is about was out of reach. The card now takes at most half the pane (the options
// scroll inside it, T1806) and can fold to one line; folded, its keys still work.
//
// jsdom computes no layout, so the height cap is pinned as the CSS contract that produces it (the
// same approach as T1806); the fold is pinned as behaviour.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import { appCss } from "@/__tests__/helpers/app-css";

afterEach(cleanup);

const DESC = "A two-line description, the kind his five-option card carried under every row of the list.";
const fiveOptions = {
  header: "Do we fix your system prompt?",
  multiSelect: false,
  options: [
    { index: 1, label: "Line 3 + 3 additions (Recommended)", desc: DESC, selected: true },
    { index: 2, label: "Only line 3", desc: DESC },
    { index: 3, label: "Show me the diff first", desc: DESC },
    { index: 4, label: "Type something." },
    { index: 5, label: "Chat about this" },
  ],
} as never;

const css = appCss();
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, `rule ${selector}`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
};

describe("T1840 - the question card leaves the conversation reachable", () => {
  // T1881 (owner s851 10:49) SUPERSEDES the half-pane cap: the card is part of the conversation's
  // own scroll now (AuqCardInFlow.t1881.test.tsx), so the message above it is one scroll away.
  it("T1881: no half-pane cap on the composer strip any more", () => {
    // (the shell's own `:has` rule only orders the status line; no rule caps the strip's height)
    expect(css).not.toMatch(/\.lc-content-col:has\(> \.lc-pane-input--question\)[^{]*\{[^}]*max-height/);
    expect(rule(".lc-auq")).not.toMatch(/max-height/);
  });

  it("folds to a one-line bar and opens again; the conversation gets the room", () => {
    render(<PtyAuqPrompt menu={fiveOptions} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    const card = screen.getByTestId("pty-auq-card");
    fireEvent.click(screen.getByRole("button", { name: "Hide question" }));
    expect(card.getAttribute("data-collapsed")).toBe("1");
    // R49 layout A: the folded bar says which question it is.
    expect(screen.getByTestId("pty-auq-title").textContent).toMatch(/^Question/);
    expect(screen.queryAllByTestId("pty-auq-option")).toHaveLength(0);
    expect(screen.queryByText("Do we fix your system prompt?")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(card.getAttribute("data-collapsed")).toBe("0");
    expect(screen.getAllByTestId("pty-auq-option")).toHaveLength(5);
  });

  it("the selection survives folding, and the keys still answer while folded", () => {
    const onSelect = vi.fn();
    render(<PtyAuqPrompt menu={fiveOptions} onSelect={onSelect} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    const card = screen.getByTestId("pty-auq-card");
    fireEvent.keyDown(card, { key: "3" });
    fireEvent.click(screen.getByRole("button", { name: "Hide question" }));
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    const focused = screen.getAllByTestId("pty-auq-option").find((o) => o.getAttribute("data-focus") === "1");
    expect(focused?.getAttribute("data-auq-index")).toBe("3");
    // Folded: keys move the focus and Enter answers, with the options not on screen.
    fireEvent.click(screen.getByRole("button", { name: "Hide question" }));
    fireEvent.keyDown(card, { key: "2" });
    fireEvent.keyDown(card, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it("Enter on the free-text row while folded opens the card, so the field is visible", () => {
    render(<PtyAuqPrompt menu={fiveOptions} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    const card = screen.getByTestId("pty-auq-card");
    fireEvent.click(screen.getByRole("button", { name: "Hide question" }));
    fireEvent.keyDown(card, { key: "4" });
    fireEvent.keyDown(card, { key: "Enter" });
    expect(card.getAttribute("data-collapsed")).toBe("0");
    expect(screen.getByPlaceholderText(/Your own answer/)).toBeTruthy();
  });
});
