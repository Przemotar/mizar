// @vitest-environment jsdom
//
// T1777 (owner s847 08:38, screenshot `clipboard-1789886301944.png`) — an AskUserQuestion whose
// options carry a `preview` broke the card: option 2 read "Service registered at │ EventSystem │",
// i.e. a slice of the TUI's preview PANEL, `Chat about this` was not a row at all, and ↑/↓ did
// nothing. Cause: with a preview Claude Code switches its TUI to a side-by-side layout, and a card
// built from SCREEN ROWS then maps rows to options wrongly.
//
// His ruling: build the card from the tool_use INPUT (questions[].options[].preview); the screen
// only confirms the menu is up; the preview panel sits beside the options and follows the focus;
// `Chat about this` is always the last row; ↑/↓ and 1-9 move the focus and drive by option INDEX.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import { auqMenusFromToolUse, withChatExitRow } from "@/lib/pty-auq";

/** The card's menu: the payload's questions plus the exit row the lifecycle appends. */
const cardMenu = (input: unknown) => withChatExitRow(auqMenusFromToolUse(input)[0]!);

afterEach(cleanup);

const noop = { onSelect: vi.fn(), onSubmitText: vi.fn(), onSubmit: vi.fn() };

/** A question of the shape that broke it: three options, each with its own ASCII schematic. */
const INPUT = {
  questions: [
    {
      question: "How should the cache be warmed?",
      header: "Cache",
      options: [
        {
          label: "Service registered at start",
          description: "one service, registered once",
          preview: "┌───────────┐\n│ EventSystem │\n└───────────┘",
        },
        {
          label: "Editor sweep",
          description: "a pass over the scene in the editor",
          preview: "override ProcessTouchPress(...)",
        },
        { label: "Change nothing", preview: "(no change)" },
      ],
    },
  ],
};

describe("T1777 — the preview card is built from the tool_use data", () => {
  it("THE CASE: the payload's previews survive, and `Chat about this` is the last row", () => {
    const menu = cardMenu(INPUT);
    expect(menu).toBeTruthy();
    expect(menu!.options.map((o) => o.label)).toEqual([
      "Service registered at start",
      "Editor sweep",
      "Change nothing",
      "Chat about this",
    ]);
    expect(menu!.options[0]!.preview).toContain("EventSystem");
    expect(menu!.options[1]!.preview).toContain("ProcessTouchPress");
    // The exit row is the launcher's own addition and previews nothing.
    expect(menu!.options[3]!.preview).toBeUndefined();
    // No option label carries a slice of another option's preview panel.
    for (const o of menu!.options) expect(o.label).not.toContain("│");
  });

  it("the preview panel shows the FOCUSED option's schematic and follows ↑/↓", () => {
    const menu = cardMenu(INPUT);
    render(<PtyAuqPrompt menu={menu!} {...noop} />);
    const card = screen.getByTestId("pty-auq-card");
    expect(screen.getByTestId("pty-auq-preview").textContent).toContain("EventSystem");
    fireEvent.keyDown(card, { key: "ArrowDown" });
    expect(screen.getByTestId("pty-auq-preview").textContent).toContain("ProcessTouchPress");
    fireEvent.keyDown(card, { key: "ArrowUp" });
    expect(screen.getByTestId("pty-auq-preview").textContent).toContain("EventSystem");
  });

  it("1-9 move the focus, and Enter drives by option INDEX, never by screen row", () => {
    const onSelect = vi.fn();
    const menu = cardMenu(INPUT);
    render(<PtyAuqPrompt menu={menu!} {...noop} onSelect={onSelect} />);
    const card = screen.getByTestId("pty-auq-card");
    fireEvent.keyDown(card, { key: "2" });
    expect(screen.getByTestId("pty-auq-preview").textContent).toContain("ProcessTouchPress");
    fireEvent.keyDown(card, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(1); // 0-based position of option 2
  });

  it("the exit row is selectable like any other, and is last", () => {
    const onSelect = vi.fn();
    const menu = cardMenu(INPUT);
    render(<PtyAuqPrompt menu={menu!} {...noop} onSelect={onSelect} />);
    const rows = screen.getAllByTestId("pty-auq-option");
    expect(rows.length).toBe(4);
    expect(rows[3]!.getAttribute("data-exit")).toBe("1");
    fireEvent.click(rows[3]!);
    expect(onSelect).toHaveBeenCalledWith(3);
  });

  it("a question with NO previews keeps the old single-column card (s846 fixture)", () => {
    const menu = cardMenu({
      questions: [
        {
          question: "Plain question?",
          options: [{ label: "Yes" }, { label: "No" }],
        },
      ],
    });
    render(<PtyAuqPrompt menu={menu!} {...noop} />);
    expect(screen.queryByTestId("pty-auq-preview")).toBeNull();
    expect(screen.getByTestId("pty-auq-card").getAttribute("data-preview")).toBe("0");
  });
});
