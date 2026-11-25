// @vitest-environment jsdom
//
// B51 (owner report 2026-10-02 23:49): a message that starts with `4. Do it now` was drawn as
// `1. Do it now` - the `ol` renderer dropped the list's first number. Claude Code's own screen
// shows 4, and the pane must say what the operator wrote.

import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { Markdown } from "@/components/claude/Markdown";

afterEach(cleanup);

describe("an ordered list keeps its first number", () => {
  it("a message starting with `4.` is item 4", () => {
    const { container } = render(<Markdown>{"4. Do it now, and open the previous frame's final."}</Markdown>);
    expect(container.querySelector("ol")?.getAttribute("start")).toBe("4");
  });

  it("a list `3.` `4.` starts at 3", () => {
    const { container } = render(<Markdown>{"Next steps:\n\n3. measure\n4. fix"}</Markdown>);
    const ol = container.querySelector("ol");
    expect(ol?.getAttribute("start")).toBe("3");
    expect(ol?.querySelectorAll("li")).toHaveLength(2);
  });

  it("a list from 1 carries no start attribute", () => {
    const { container } = render(<Markdown>{"1. one\n2. two"}</Markdown>);
    expect(container.querySelector("ol")?.hasAttribute("start")).toBe(false);
  });
});
