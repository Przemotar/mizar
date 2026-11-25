// @vitest-environment jsdom
//
// s837 point 30 (owner, shots 14-15, 11:06) — in the expanded diff a line "wrapped" so that a
// single word landed on the second row while the rest of it was cut off on the right; reading it
// meant dragging the selection sideways. Point 14 (batch 2) had already removed the 200-character
// cap, so this was not truncation.
//
// MEASURED cause, in the library's own stylesheet: react-diff-viewer-continued gives its table
// `min-width: 1000px; overflow-x: auto` and every `pre` inside it `width: fit-content`
// (node_modules/react-diff-viewer-continued/lib/cjs/src/styles.js, `diffContainer`). The diff
// therefore wrapped at one thousand pixels whatever the pane measured, and the wrapper — which
// clips rather than scrolls (s836 point L) — hid the remainder instead of revealing it.
//
// OWNER'S LAW (11:06): a session element must NEVER need horizontal scrolling; everything wraps.
// jsdom has no layout engine, so the law is pinned where it is actually decided: the style
// contract the renderers carry.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { DiffView, WRAP_STYLES } from "@/components/claude/tools/DiffView";
import { CollapsibleOutput } from "@/components/claude/tools/CollapsibleOutput";

const LONG_LINE = `const value = "${"abcdefghij".repeat(30)}";`;

afterEach(cleanup);

describe("nothing in the session pane scrolls sideways (s837 point 30)", () => {
  it("the diff table takes the parent's width instead of the library's 1000 px floor", () => {
    const container = String(WRAP_STYLES.diffContainer);
    expect(container).toContain("min-width: 0 !important");
    expect(container).toContain("width: 100% !important");
    expect(container).toContain("table-layout: fixed !important");
    expect(container).toContain("overflow-x: hidden !important");
    // the second half of the library's default: a `pre` sized to its longest line
    expect(container).toContain("& pre { width: auto !important");
  });

  it("the diff's own container clips rather than offering a horizontal scrollbar", () => {
    render(<DiffView oldValue="a" newValue={LONG_LINE} startExpanded />);
    const view = screen.getByTestId("diff-view");
    const scrollers = Array.from(view.querySelectorAll<HTMLElement>("*")).filter(
      (el) => el.style.overflowX === "auto" || el.style.overflowX === "scroll" || el.style.overflow === "auto",
    );
    expect(scrollers.map((el) => el.tagName)).toEqual([]);
  });

  it("an OUTPUT block wraps — there is no non-wrapping mode left to opt into", () => {
    render(<CollapsibleOutput content={LONG_LINE} />);
    const pre = document.querySelector("pre")!;
    expect(pre.style.whiteSpace).toBe("pre-wrap");
    expect(pre.style.overflowWrap).toBe("anywhere");
    expect(pre.style.overflowX).toBe("hidden");
    expect(pre.style.overflowY).toBe("auto");
  });

});
