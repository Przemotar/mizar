// @vitest-environment jsdom
//
// T1770 F3 (owner ruling s847 11:14) — the ONE centred column, capped. B168 (owner 2026-10-13): the
// width is fixed at 1080 px (the Display panel's "Session width" setting is gone).

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { ContentWidthColumn, CONTENT_MAX_WIDTH } from "@/components/pane/ContentWidthColumn";

afterEach(cleanup);

describe("the content width", () => {
  it("is fixed at 1080 px", () => {
    expect(CONTENT_MAX_WIDTH).toBe(1080);
  });
});

describe("the centred column", () => {
  // T1783 (s847): the STREAM left this column - its scroll container must be the full pane or the
  // scrollbar lands mid-window (PaneShellColumn.s847.test.tsx). The menus, the composer and the
  // bottom bar still share one capped column, which is what keeps them aligned with each other.
  it("caps and centres ONE column - the menus, the composer and the bottom bar inside it", () => {
    render(
      <ContentWidthColumn>
        <div data-testid="auq" />
        <div data-testid="composer" />
        <div className="lc-pane-status" data-testid="statusbar" />
      </ContentWidthColumn>,
    );
    const col = screen.getByTestId("content-width-column");
    // T1841: the column carries the conversation's insets, so its cap adds them back.
    expect(col.style.maxWidth).toBe("calc(1080px + var(--lc-col-pad-l) + var(--lc-col-pad-r))");
    expect(col.style.margin).toBe("0px auto");
    expect(col.getAttribute("data-max-width")).toBe("1080");
    expect(col.className.includes("lc-content-col--capped")).toBe(true);
    // One wrapper, not three: all three surfaces are descendants of the same column.
    for (const id of ["auq", "composer", "statusbar"]) {
      expect(col.contains(screen.getByTestId(id))).toBe(true);
    }
    // The bottom bar keeps every item and its order - the cap makes it wrap, never hide.
    expect(screen.getByTestId("statusbar").parentElement).toBe(col);
  });
});
