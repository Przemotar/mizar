// @vitest-environment jsdom
//
// B105 (owner 2026-10-09): a table drawn with box-drawing characters in a reply rendered with gaps
// and a drifting right edge - the bundled mono font has no box-drawing glyphs. Such a block is set
// in a system monospace that has both, at the font's own line height, never wrapped.
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { CodeBlock, BOX_DRAWING_RE } from "../claude/CodeBlock";

afterEach(() => cleanup());

const TABLE = [
  "┌─────────────┬────────────────┐",
  "│ Layout      │ Modules        │",
  "├─────────────┼────────────────┤",
  "│ A: desk     │ keys + dial    │",
  "└─────────────┴────────────────┘",
].join("\n");

describe("B105 - a box-drawn table keeps its grid", () => {
  it("is detected by its box-drawing characters, and plain text is not", () => {
    expect(BOX_DRAWING_RE.test(TABLE)).toBe(true);
    expect(BOX_DRAWING_RE.test("| a | b |\n|---|---|")).toBe(false);
  });

  it("renders unwrapped, in the frame-capable font, at the font's own line height", () => {
    const { container } = render(<CodeBlock language="text" code={TABLE} dark />);
    const pre = container.querySelector("pre[data-code-body]") as HTMLElement;
    expect(pre.getAttribute("data-box-drawing")).toBe("true");
    expect(pre.style.whiteSpace).toBe("pre");
    expect(pre.style.lineHeight).toBe("normal");
    expect(pre.style.fontFamily).toMatch(/Consolas/);
    expect(pre.textContent).toBe(TABLE);
  });

  it("leaves an ordinary text block as it was (wrapping, the app's mono font)", () => {
    const { container } = render(<CodeBlock language="text" code={"just a note"} dark />);
    const pre = container.querySelector("pre[data-code-body]") as HTMLElement;
    expect(pre.hasAttribute("data-box-drawing")).toBe(false);
    expect(pre.style.whiteSpace).toBe("pre-wrap");
  });
});
