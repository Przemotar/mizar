// T1831: with four panes a session has little height, and its content should take most of it.
// One test per change:
//   2. the bottom gap under the last message is a small fixed one;
//   3. an open, finished work card has no header ROW (the toggle sits in its first step's corner);
//   4. a short pane gets the compact composer.
// (Point 1, no panel where nothing was started, is in dock/__tests__/DockFold.b911.test.tsx.)

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isShortPane, SHORT_PANE_PX } from "@/lib/pane-density";
import { appCss } from "@/__tests__/helpers/app-css";

const src = (rel: string) => readFileSync(join(process.cwd(), "src", ...rel.split("/")), "utf8");

describe("2. the bottom gap is small and fixed", () => {
  it("the stream's bottom padding and the list footer are 8 px each (were 28 + 28)", () => {
    // T1841: the side insets are the column tokens now; the bottom padding is still 8 px.
    expect(src("components/stream-view/StreamView.tsx")).toContain('padding: "12px var(--lc-col-pad-l) 8px var(--lc-col-pad-l)"');
    expect(src("components/claude/Messages.tsx")).toMatch(/<div style=\{\{ paddingBottom: 8, display: "flow-root" \}\}>\{context\?\.footer/);
  });
});

describe("4. a short pane gets the compact composer", () => {
  it("the threshold", () => {
    expect(isShortPane(470)).toBe(true); // a quarter of a 1000 px window
    expect(isShortPane(940)).toBe(false); // half of it
    expect(isShortPane(0)).toBe(false); // not measured yet
    expect(SHORT_PANE_PX).toBe(640);
  });
  it("the pane carries data-short and the stylesheet compacts the composer under it", () => {
    expect(src("components/pane/PaneShell.tsx")).toMatch(/data-short=\{short \? "1" : undefined\}/);
    const css = appCss();
    // T1841: no side padding (the input box sits on the column edges).
    expect(css).toMatch(/\.lc-pane\[data-short\] \.lc-pane-input \{ padding: 2px 0; \}/);
    // B28 (2026-09-29): the statusline is one 24 px line in every pane - no short 20 px bar, which
    // put a row's composers 4 px apart in a mixed grid.
    expect(css).not.toMatch(/\.lc-pane\[data-short\] \.lc-pane-status \{ height: 20px; \}/);
    // B155 (A4): one hint in every pane, short panes included - the short twin is gone.
    expect(css).not.toMatch(/lc-hint-short \{ display: inline; \}/);
  });
  // B3 -> B28: jsdom has no layout, so the geometry (every footer inside its pane, one line, the
  // composers of a row aligned) is asserted by the render gate states `52-b3-five-pane-mixed-footer`
  // and `71-b28-footer-one-line-4-panes`. This pins the rule that makes it hold: the statusline never
  // wraps (the capped column's `flex-wrap` rule is gone) and its collapse rules measure the column.
});
