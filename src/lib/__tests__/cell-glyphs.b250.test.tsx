// @vitest-environment jsdom
//
// B250 B15 (QA run C39): /context's legend rows that start with ⛁ / ⛶ sat out of column, because the
// browser drew those glyphs wider than one monospace cell. Each is boxed to one cell now.

import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { SystemTextMessage } from "@/components/claude/messages/SystemTextMessage";
import { hasCellGlyphs } from "../cell-glyphs";

const LEGEND = ["  ⛁ Messages: 8.7k tokens (0.9%)", "  ⛁ Compact buffer: 3k tokens (0.3%)", "  ⛶ Free space: 950k (95%)"].join("\n");

describe("B15 the /context grid keeps its columns", () => {
  it("finds the grid glyphs and leaves plain text alone", () => {
    expect(hasCellGlyphs(LEGEND)).toBe(true);
    expect(hasCellGlyphs("Total cost: $0.00\nDuration: 3s")).toBe(false);
  });

  it("boxes every grid glyph in a one-cell span, the text unchanged", () => {
    const { container } = render(<SystemTextMessage text={LEGEND} />);
    const boxes = container.querySelectorAll(".lc-cell-glyph");
    expect(boxes).toHaveLength(3);
    expect(container.querySelector("pre")!.textContent).toBe(LEGEND);
  });
});
