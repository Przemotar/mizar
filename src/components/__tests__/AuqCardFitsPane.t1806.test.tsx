// @vitest-environment jsdom
//
// T1806 (report: when an AskUserQuestion card is long, its bottom buttons are out of sight).
// His card: 4 multi-select options with two-line descriptions, 2 tabs. It filled the pane and the
// row under the options (Confirm, the key hint) was clipped by the pane edge with nothing to scroll:
// the card sat in the composer strip, which is `flex-shrink: 0`, and had no scroll region of its own.
//
// FAILS BEFORE: there was no scroll container at all, so the options and the action row were
// siblings in one un-scrollable box. jsdom computes no layout, so this pins the STRUCTURE (options
// inside the scroll region, action row outside it) and the CSS contract that makes it shrink.
// Rendered check (s848): a 460 px window, the card's key hint stays visible under a clipped list.

import { describe, it, expect, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";

afterEach(cleanup);

const LONG =
  "The live preview should look like a photograph, not a 3D model: real bounced light, soft shadows, rounded furniture edges, better tone mapping.";

const hisCard = {
  header: "Co ma byc na pierwszy rzut oka najbardziej inne w nowej wersji?",
  multiSelect: true,
  tabTitles: ["Skok", "Forma"],
  tabIndex: 0,
  options: [
    { index: 1, label: "Obraz sceny (realizm)", desc: LONG, checked: true },
    { index: 2, label: "Wyglad aplikacji", desc: LONG, checked: true },
    { index: 3, label: "Sposob pracy", desc: LONG, checked: true },
    { index: 4, label: "New features", desc: LONG, checked: true, selected: true },
    { index: 5, label: "Type something", checked: false },
  ],
} as never;

const css = readFileSync(join(__dirname, "..", "..", "styles.css"), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, `rule ${selector}`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
};

describe("T1806 - a long question card keeps its action row in view", () => {
  it("THE CASE: the options scroll inside the card; Confirm and the key hint are outside the scroll region", () => {
    render(<PtyAuqPrompt menu={hisCard} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
    const scroll = screen.getByTestId("pty-auq-scroll");
    const card = screen.getByTestId("pty-auq-card");
    expect(scroll.parentElement).toBe(card);
    // Every option is inside the scroll region...
    for (const o of screen.getAllByTestId("pty-auq-option")) expect(scroll.contains(o)).toBe(true);
    // ...and the action row and the key hint are pinned below it, as the card's own children.
    // R49 layout A: the key hint and the primary action share ONE foot, pinned below the scroll.
    const foot = screen.getByRole("button", { name: /^(Submit|Next question →)$/ }).closest(".lc-auq-foot")!;
    expect(foot.contains(screen.getByTestId("pty-auq-keys"))).toBe(true);
    expect(scroll.contains(foot)).toBe(false);
    expect(foot.parentElement).toBe(card);
    // The question and the tabs are pinned above it.
    expect(scroll.contains(screen.getByText(/pierwszy rzut oka/))).toBe(false);
    expect(scroll.contains(screen.getByTestId("pty-auq-tabs"))).toBe(false);
  });

  // T1881 (owner s851) SUPERSEDES the inner scroll: the card now sits at the end of the conversation
  // at its full height, so the action row can never be cut off - the conversation scrolls instead.
  it("T1881: the card is a column with no inner scroller and no height cap", () => {
    expect(rule(".lc-auq")).toMatch(/display: flex;[\s\S]*flex-direction: column;/);
    expect(rule(".lc-auq")).not.toMatch(/max-height/);
    expect(css).not.toMatch(/\.lc-auq > \.lc-auq-scroll \{/);
    expect(rule(".lc-auq-slot")).toMatch(/min-height: 0;/);
  });

  it("the row the keys move to is scrolled into view", () => {
    const seen: string[] = [];
    const orig = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this.getAttribute("data-auq-index") ?? "");
    };
    try {
      render(<PtyAuqPrompt menu={hisCard} onSelect={vi.fn()} onSubmitText={vi.fn()} onSubmit={vi.fn()} />);
      fireEvent.keyDown(screen.getByTestId("pty-auq-card"), { key: "ArrowDown" });
      expect(seen.at(-1)).toBe("5");
    } finally {
      Element.prototype.scrollIntoView = orig;
    }
  });
});
