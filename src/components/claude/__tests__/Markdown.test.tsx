// @vitest-environment jsdom
//
// Covers the Markdown renderer — the assistant-text content the user reads most.
// Uses async findBy* because the component throttles text via useThrottledText(100ms)
// before the first paint, so the rendered DOM appears on a later tick.

import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { Markdown } from "../Markdown";

afterEach(cleanup);

describe("Markdown (assistant content renderer — T630 coverage)", () => {
  it("renders a heading as an <h*> element", async () => {
    const { findByText } = render(<Markdown>{"# Hello world"}</Markdown>);
    const h = await findByText("Hello world");
    expect(h.tagName.toLowerCase()).toMatch(/^h[1-6]$/);
  });

  it("renders inline code in a <code> element", async () => {
    const { findByText } = render(<Markdown>{"use the `spawn` call"}</Markdown>);
    const code = await findByText("spawn");
    expect(code.tagName.toLowerCase()).toBe("code");
  });

  it("renders list items", async () => {
    const { findByText } = render(<Markdown>{"- first\n- second"}</Markdown>);
    expect((await findByText("first")).closest("li")).toBeTruthy();
    expect((await findByText("second")).closest("li")).toBeTruthy();
  });

  it("renders a link with its href", async () => {
    const { findByText } = render(<Markdown>{"[Anthropic](https://anthropic.com)"}</Markdown>);
    const a = await findByText("Anthropic");
    expect(a.closest("a")?.getAttribute("href")).toBe("https://anthropic.com");
  });

  it("renders GFM bold text", async () => {
    const { findByText } = render(<Markdown>{"this is **important**"}</Markdown>);
    const strong = await findByText("important");
    expect(strong.tagName.toLowerCase()).toMatch(/^(strong|b)$/);
  });
});
