// @vitest-environment jsdom
//
// s836 point L (owner: "two different diffs, rendered differently") - one renderer for both diff
// sources, and lines that WRAP.
//
// Before: an Edit rendered as a numbered diff with a gutter, while a Bash edit (point H) rendered
// the raw `git diff` text - `---` / `+++` / `@@` as literal lines in a <pre> with a horizontal
// scrollbar. Two different pictures of the same kind of fact.

// B264 (O1): the Bash widget and its git-diff rows (BareEditDiffs) are gone - the classic widgets
// could not be reached - so only the wrap contract of the remaining renderer stays pinned here.

import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { DiffView } from "@/components/claude/tools/DiffView";

afterEach(cleanup);

describe("lines wrap - there is no horizontal scrollbar to chase", () => {
  const LONG = "x".repeat(300);

  it("the content cell is pre-wrap / anywhere, and only the vertical axis scrolls", () => {
    const { container } = render(
      <DiffView startExpanded oldValue={`${LONG}\nkeep`} newValue={`${LONG}!\nkeep`} />,
    );
    // the emitted stylesheet carries the wrap rules (emotion classes, so read the CSS text)
    const css = Array.from(document.querySelectorAll("style"))
      .map((s) => s.textContent ?? "")
      .join("\n");
    expect(css).toContain("white-space:pre-wrap!important");
    expect(css).toContain("overflow-wrap:anywhere!important");
    // the scroll container never offers a horizontal bar
    const scroller = container.querySelector('[data-testid="diff-view"] > div:last-child') as
      | HTMLElement
      | null;
    expect(scroller?.style.overflowX).toBe("hidden");
    expect(scroller?.style.overflowY).toBe("auto");
  });

  it("the diff table is still a table - the gutter keeps its own column", () => {
    render(<DiffView startExpanded oldValue={`${LONG}\nkeep`} newValue={`${LONG}!\nkeep`} />);
    // The row CONTENT is computed in the library's worker, which jsdom never runs - so this
    // asserts the frame (a table with its gutter columns), and the per-hunk line numbering is
    // pinned at the prop level in DiffViewHunkProps.s836.test.tsx instead of guessed at here.
    const table = document.querySelector("table");
    expect(table).toBeTruthy();
    expect(table!.querySelectorAll("col").length).toBeGreaterThan(1);
  });
});
