// @vitest-environment jsdom
//
// B515 (report 2026-11-12-2258): his message held numbered lists separated by plain lines; Markdown
// made them one list numbered 1..N, while Claude Code shows the numbers he typed.

import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { UserTextMessage } from "@/components/claude/messages/UserTextMessage";
import { Markdown } from "@/components/claude/Markdown";

afterEach(cleanup);

const TYPED = [
  "5. Connection: as recommended.",
  "6. Look: two or three variants.",
  "Here are my answers:",
  "1. as I wrote above",
  "2. not yet",
  "3. everything complete",
].join("\n");

const numbers = (root: HTMLElement) => [...root.querySelectorAll("ol > li")].map((li) => (li as HTMLLIElement).value);

describe("B515 typed list numbers", () => {
  it("his bubble keeps the numbers he typed", () => {
    const { container } = render(<UserTextMessage text={TYPED} />);
    expect(numbers(container)).toEqual([5, 6, 1, 2, 3]);
  });

  it("the assistant's markdown keeps CommonMark numbering", () => {
    const { container } = render(<Markdown>{"3. a\n7. b"}</Markdown>);
    expect(container.querySelector("ol")?.getAttribute("start")).toBe("3");
    expect([...container.querySelectorAll("li")].every((li) => !li.hasAttribute("value"))).toBe(true);
  });
});
