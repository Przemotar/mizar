// @vitest-environment jsdom
//
// B893 (found using the final build live, 2026-12-21): a click on "Yes" popped the row's number for
// 180 ms, then the card looked untouched for half a second, until Claude Code's screen moved on. And
// among four panes an Edit's card was taller than its pane, its "No" cut off. FAILS BEFORE.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AuqMenu } from "@/lib/pty-auq";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";

const ROWS = ["1  a", "2  b", "3  c", "4 -d", "4 +D", "5  e", "6  f", "7  g"];
const menu = (over: Partial<AuqMenu> = {}): AuqMenu => ({
  source: "permission",
  header: "Do you want to make this edit to prices.js?",
  preamble: ROWS.join("\n"),
  options: [
    { index: 1, label: "Yes", selected: true },
    { index: 2, label: "No", selected: false },
  ],
  permission: { tool: "Edit file", command: "prices.js" },
  ...over,
} as unknown as AuqMenu);
const card = (m: AuqMenu, onSelect = vi.fn(), notice: string | null = null) => (
  <div data-testid="transcript"><PtyAuqPrompt menu={m} onSelect={onSelect} onSubmitText={vi.fn()} onSubmit={vi.fn()} notice={notice} /></div>
);
const options = () => screen.getAllByTestId("pty-auq-option");
const waiting = () => screen.getByTestId("pty-auq-card").dataset.answering === "1";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("B893: an answer on its way", () => {
  it("stays marked, says so and takes no second click until the screen moves on", () => {
    const onSelect = vi.fn();
    const r = render(card(menu(), onSelect));
    fireEvent.click(options()[0]!);
    expect(options().map((o) => o.dataset.answered)).toEqual(["1", undefined]);
    expect(waiting()).toBe(true);
    expect(screen.getByTestId("pty-auq-keys").textContent).toBe("Sending your answer…");
    fireEvent.click(options()[1]!);
    expect(onSelect).toHaveBeenCalledTimes(1);
    r.rerender(card(menu({ header: "Do you want to run this command?" }), onSelect));
    expect(waiting()).toBe(false);
    fireEvent.click(options()[1]!);
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it("gives the choices back when the drive stopped, or after 4 s with no change", () => {
    const r = render(card(menu()));
    fireEvent.click(options()[0]!);
    r.rerender(card(menu(), vi.fn(), "The terminal did not show it."));
    expect(waiting()).toBe(false);
    r.rerender(card(menu()));
    fireEvent.click(options()[0]!);
    act(() => void vi.advanceTimersByTime(4100));
    expect(waiting()).toBe(false);
  });

  it("a tick in a several-choice list is not an answer", () => {
    render(card(menu({ source: undefined, multiSelect: true } as Partial<AuqMenu>)));
    fireEvent.click(options()[0]!);
    expect(waiting()).toBe(false);
  });
});

describe("B893: an Edit's card in a short pane", () => {
  const heights = (cardPx: number, viewPx: number) => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(cardPx);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(viewPx);
  };
  const shown = () => [...document.querySelectorAll(".lc-auq-file-row")].map((e) => e.textContent);
  it("taller than its pane: one unchanged row on each side of the change", () => {
    heights(500, 415);
    render(card(menu()));
    expect(shown()).toEqual(["3  c", "4 -d", "4 +D", "5  e"]);
  });
  it("where it fits, the whole excerpt", () => {
    heights(400, 415);
    render(card(menu()));
    expect(shown()).toEqual(ROWS);
  });
});
