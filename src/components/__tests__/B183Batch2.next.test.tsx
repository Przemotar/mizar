// @vitest-environment jsdom
//
// B183 (16, SPEC item 16 - "next question", owner 2026-10-18: "build all of them as you recommend"):
// in a multi-question card the answer he picks is marked at once; the next question enters
// from 12 px right (180 ms), Back from the left; the head says "2 of 3". Only on a live
// change - a card that mounts on a later question plays nothing - and nothing under Motion Off.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import type { AuqMenu } from "@/lib/pty-auq";

// jsdom has no Web Animations: the enter is recorded instead
const animate = vi.fn();
beforeEach(() => {
  document.documentElement.removeAttribute("data-motion");
  animate.mockClear();
  (HTMLElement.prototype as unknown as { animate: unknown }).animate = animate;
});
afterEach(() => {
  cleanup();
  delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
});

const noop = { onSelect: vi.fn(), onSubmitText: vi.fn(), onSubmit: vi.fn() };
const QS = ["Which colour for the header?", "Which size?", "Any extras?"];
function menu(tab: number, extra: Partial<AuqMenu> = {}): AuqMenu {
  return {
    header: QS[tab]!,
    options: [
      { index: 1, label: `Option A${tab}`, selected: true },
      { index: 2, label: `Option B${tab}`, selected: false },
      { index: 3, label: "Chat about this", selected: false },
    ],
    tabTitles: ["Colour", "Size", "Extras"],
    tabIndex: tab,
    multiSelect: false,
    ...extra,
  };
}
const body = (c: HTMLElement) => c.querySelector(".lc-ask-body")!;
const step = (c: HTMLElement) => c.querySelector("[data-testid='pty-auq-tag']")!;
const row = (c: HTMLElement, i: number) => c.querySelector(`[data-testid='pty-auq-option'][data-auq-index='${i}']`)!;

describe("B183 (16): the next question", () => {
  it("a card that mounts on question 2 is still; moving on to 3 enters from the right and the step counts on", () => {
    const { container, rerender } = render(<PtyAuqPrompt menu={menu(1)} {...noop} />);
    expect(body(container).getAttribute("data-turn")).toBeNull();
    expect(animate).not.toHaveBeenCalled();
    const scroll = container.querySelector("[data-testid='pty-auq-scroll']");
    rerender(<PtyAuqPrompt menu={menu(2)} {...noop} />);
    expect(step(container).textContent).toContain("3 of 3");
    expect(body(container).getAttribute("data-turn")).toBe("next");
    // the body and the options enter on the nodes already there (no remount)
    expect(container.querySelector("[data-testid='pty-auq-scroll']")).toBe(scroll);
    expect(animate).toHaveBeenCalledTimes(2);
    expect(animate.mock.calls[0]![0][0].transform).toBe("translateX(12px)");
  });

  it("Back enters from the left", () => {
    const { container, rerender } = render(<PtyAuqPrompt menu={menu(2)} {...noop} />);
    rerender(<PtyAuqPrompt menu={menu(1)} {...noop} />);
    expect(body(container).getAttribute("data-turn")).toBe("back");
    expect(animate.mock.calls[0]![0][0].transform).toBe("translateX(-12px)");
  });

  it("REVIEW: after a mouse pick the keys stay with the card across the next question, and still drive it", () => {
    const onSelect = vi.fn();
    const { container, rerender } = render(<PtyAuqPrompt menu={menu(0)} {...noop} onSelect={onSelect} />);
    const clicked = row(container, 2) as HTMLButtonElement;
    clicked.focus(); // WebView2 focuses a clicked button
    fireEvent.click(clicked);
    rerender(<PtyAuqPrompt menu={menu(1)} {...noop} onSelect={onSelect} />);
    // on the card, not on the clicked row: a button takes its own Enter, and that row is the next question's now
    expect(document.activeElement).toBe(container.querySelector('[data-testid="pty-auq-card"]'));
    expect(clicked.isConnected).toBe(true);
    onSelect.mockClear();
    fireEvent.keyDown(document.activeElement!, { key: "1" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(0);
  });

  it("the picked answer is marked; a new question drops the mark", () => {
    const { container, rerender } = render(<PtyAuqPrompt menu={menu(0)} {...noop} />);
    fireEvent.click(row(container, 2));
    expect(row(container, 2).getAttribute("data-answered")).toBe("1");
    expect(row(container, 1).getAttribute("data-answered")).toBeNull();
    rerender(<PtyAuqPrompt menu={menu(1)} {...noop} />);
    expect(container.querySelectorAll("[data-testid='pty-auq-option'][data-answered]").length).toBe(0);
  });

  it("Motion Off: no enter - the step text carries the progress", () => {
    document.documentElement.setAttribute("data-motion", "off");
    const { container, rerender } = render(<PtyAuqPrompt menu={menu(0)} {...noop} />);
    rerender(<PtyAuqPrompt menu={menu(1)} {...noop} />);
    expect(step(container).textContent).toContain("2 of 3");
    expect(body(container).getAttribute("data-turn")).toBeNull();
    expect(animate).not.toHaveBeenCalled();
  });
});
