// @vitest-environment jsdom
//
// B54 (owner report 2026-10-05 06:53): Claude's message before a question sat INSIDE the question
// card, as a quoted plain block ("Claude's message (read from the terminal ...)"). The owner: it
// is on the terminal, so render it like the rest of the conversation. It is now a message row
// above the card (the live reply's row: bullet, the conversation's Markdown), and the card holds
// only the question.
//
// FAILS BEFORE: the text was in `pty-auq-context` inside the card and no row stood above it.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { buildTuiCards, type TuiCardsArgs } from "../stream-view/TuiCards";
import type { AuqMenu } from "@/lib/pty-auq";
import type { AuqLifecycleState } from "@/lib/auq-lifecycle";

afterEach(cleanup);

const PENDING = [
  "▌ BOOT | session 12 | main",
  "",
  "The campaign ended on 28.09, all criteria met: 5/5. It has to be closed or a new one started.",
  "",
  "Plan (one day):",
  "1. API inventory: step 1 of the spec.",
  "2. Ship the migration *this week*.",
].join("\n");

function menu(extra: Partial<AuqMenu> = {}): AuqMenu {
  return {
    header: "Where do we start?",
    options: [
      { index: 1, label: "Inventory", selected: true },
      { index: 2, label: "Chat about this", selected: false },
    ],
    tabTitles: null,
    multiSelect: false,
    pendingText: PENDING,
    ...extra,
  };
}

function cards(m: AuqMenu, transcriptMenus: AuqMenu[] = []) {
  const args = {
    sessionId: "s1",
    auq: { transcriptMenus } as unknown as AuqLifecycleState,
    ptyMenu: m,
    pluginTui: null,
    usageTui: null,
    auqDriving: false,
    auqNotice: null,
    setAuqDriving: () => {},
    setAuqNotice: () => {},
    auqDrivingRef: { current: false },
    screenMenuRef: { current: m },
  } as TuiCardsArgs;
  return buildTuiCards(args).auqCard;
}

describe("B54 - Claude's message before a question is a message of the conversation", () => {
  it("THE CASE: it renders above the card as a message row, and not inside the card", () => {
    render(<>{cards(menu())}</>);
    const row = screen.getByTestId("pty-auq-pending-row");
    expect(row.querySelector("[data-testid='live-reply-fragment']")).not.toBeNull();
    expect(row.textContent).toContain("The campaign ended on 28.09");
    // Rendered, not quoted: the numbered plan is a list, the quote bar a quote.
    expect(row.querySelectorAll("ol li")).toHaveLength(2);
    expect(row.querySelector("blockquote")?.textContent).toContain("BOOT | session 12");
    // A literal asterisk on the screen stays an asterisk.
    expect(row.textContent).toContain("*this week*");
    expect(screen.queryByTestId("pty-auq-pending-text")).toBeNull();
    expect(screen.getByText("Where do we start?")).toBeTruthy();
    // The row comes before the card.
    const card = screen.getByText("Where do we start?");
    expect(row.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("once the transcript carries the message, neither the row nor the card repeats it", () => {
    render(<>{cards(menu(), [menu({ pendingText: undefined })])}</>);
    expect(screen.queryByTestId("pty-auq-pending-row")).toBeNull();
    expect(screen.queryByTestId("pty-auq-pending-text")).toBeNull();
  });

  it("an unreadable menu keeps the message in the card, next to the raw screen", () => {
    render(<>{cards(menu({ source: "unreadable" }))}</>);
    expect(screen.queryByTestId("pty-auq-pending-row")).toBeNull();
    expect(screen.getByTestId("pty-auq-context").textContent).toContain("The campaign ended");
  });
});
