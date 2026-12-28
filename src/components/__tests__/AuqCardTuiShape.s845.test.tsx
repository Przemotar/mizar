// @vitest-environment jsdom
//
// L15 points 1-2 (owner, s845 09:30, two screenshots: the launcher on the left, the Claude Code TUI
// on the right). His verdict on the card: "sa slabe" - and the TUI on the right is the shape he
// wants. This file pins what changed, and what must not come back.
//
// FAILS BEFORE this batch: the card rendered "Claude's message this question refers to" with the
// whole preceding message (T1755 obs 2 / 5990dbf465), a tab list as a footer sentence, and three
// chrome lines under the options.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import type { AuqMenu } from "@/lib/pty-auq";

afterEach(cleanup);

const noop = { onSelect: vi.fn(), onSubmitText: vi.fn(), onSubmit: vi.fn() };

/** A four-question call, the shape of his screenshot. */
function menu(extra: Partial<AuqMenu> = {}): AuqMenu {
  return {
    header: "Jaka jest Twoja glowna rola w tworzeniu oprogramowania?",
    options: [
      { index: 1, label: "Frontend developer", desc: "React, Vue, CSS", selected: true },
      { index: 2, label: "Backend developer", desc: "API, bazy danych", selected: false },
      { index: 3, label: "Type something.", selected: false },
      { index: 4, label: "Chat about this", selected: false },
    ],
    tabTitles: ["Rola", "Styl", "Ekosystem", "Testowanie"],
    tabIndex: 1,
    multiSelect: false,
    pendingText: "A long message Claude wrote before asking.",
    ...extra,
  };
}

describe("the AskUserQuestion card is the TUI's shape (L15 points 1-2)", () => {
  it("THE REVERSAL: the message the question refers to is NOT repeated in the card", () => {
    render(<PtyAuqPrompt menu={menu()} {...noop} />);
    expect(screen.queryByTestId("pty-auq-pending-text")).toBeNull();
    expect(screen.queryByText(/message this question refers to/i)).toBeNull();
    expect(screen.queryByText(/A long message Claude wrote/)).toBeNull();
  });

  it("a multi-question call gets the tab strip, with the current question lit", () => {
    render(<PtyAuqPrompt menu={menu()} {...noop} />);
    const strip = screen.getByTestId("pty-auq-tabs");
    expect(strip.textContent).toContain("Rola");
    expect(strip.textContent).toContain("Testowanie");
    expect(strip.textContent, "the TUI's strip ends with Submit").toContain("Submit");
    const current = strip.querySelector('[data-current="1"]');
    expect(current?.textContent).toBe("Styl");
    expect(strip.querySelectorAll('[data-answered="1"]').length, "Rola is behind us").toBe(1);
  });

  it("no line of key hints: the row the keys are on carries the one Enter hint", () => {
    render(<PtyAuqPrompt menu={menu()} {...noop} />);
    expect(screen.queryByTestId("pty-auq-keys")).toBeNull();
    const rows = screen.getAllByTestId("pty-auq-option");
    expect(rows.map((r) => r.querySelectorAll("kbd").length)).toEqual([1, 0, 0, 0]);
    // the old footer sentence listing the questions is gone
    expect(screen.queryByText(/answered one at a time/i)).toBeNull();
  });

  it('"Chat about this" is its own last row, marked as the exit it is', () => {
    render(<PtyAuqPrompt menu={menu()} {...noop} />);
    const rows = screen.getAllByTestId("pty-auq-option");
    expect(rows.length).toBe(4);
    expect(rows[3]!.getAttribute("data-exit")).toBe("1");
    expect(rows[3]!.textContent).toContain("Chat about this");
    expect(rows[2]!.getAttribute("data-exit"), "the free-text row is not an exit").toBe("0");
    // the glue his screenshot showed would put both on one row
    expect(rows[2]!.textContent).not.toContain("Chat about this");
  });

  it("a single-question call has no tab strip at all", () => {
    render(<PtyAuqPrompt menu={menu({ tabTitles: null, tabIndex: undefined })} {...noop} />);
    expect(screen.queryByTestId("pty-auq-tabs")).toBeNull();
  });

  it("a menu the parser cannot drive still shows Claude's text - it is the only surface that has it", () => {
    render(<PtyAuqPrompt menu={menu({ source: "unreadable", options: [] })} {...noop} />);
    expect(screen.getByTestId("pty-auq-context").textContent).toContain("A long message Claude wrote");
  });
});
