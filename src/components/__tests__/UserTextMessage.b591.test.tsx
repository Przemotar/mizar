// @vitest-environment jsdom
//
// B591 (owner report 2026-11-20): a paragraph he typed after a blank line, starting with four
// spaces, sat in his bubble as a code block (monospace box, Copy button) - CommonMark's indented
// code. Claude Code shows his prompt as typed text; so does the bubble. A fenced block stays code,
// and a 4-space line after his text never starts a heading or a list (review of c45b4020).

import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { UserTextMessage } from "../claude/messages/UserTextMessage";

afterEach(cleanup);

const bubble = (text: string) => render(<UserTextMessage text={text} originLabel={null} />).container;

describe("B591: an indented paragraph in his bubble is text, not code", () => {
  it("four leading spaces after a blank line draw no code block; rows and indent kept", () => {
    const c = bubble('"Why\n\n    The tech meeting ... the instance.\n    - I do not know why.');
    expect(c.querySelector("pre")).toBeNull();
    expect(c.querySelector("code")).toBeNull();
    expect(c.querySelectorAll("p").length).toBe(2);
    expect(c.querySelectorAll("br").length).toBe(1);
    expect(c.textContent).toContain(" ".repeat(4) + "The tech meeting ... the instance.");
    expect(c.textContent).not.toContain("\\");
  });

  it("a fenced block he typed is still code", () => {
    expect(bubble("look:\n\n```\nnpm test\n```").querySelector("pre")).not.toBeNull();
  });

  it("a 4-space `# x` after his text is no heading", () => {
    expect(bubble("text\n    # x").querySelector("h1, h2, h3, h4, h5, h6")).toBeNull();
  });

  it("a 4-space `- item` after his text is no list", () => {
    expect(bubble("text\n    - item").querySelector("ul, ol, li")).toBeNull();
  });
});
