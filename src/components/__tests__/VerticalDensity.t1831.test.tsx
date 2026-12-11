// @vitest-environment jsdom
//
// T1831 (owner s849 09:36): "with four panes the session itself has very little vertical room ...
// the session's content should take most of it". One test per change:
//   1. the subagent strip renders NOTHING at 0 subagents (folded or not) - his screenshot showed
//      "SUBAGENTS · 0 RUNNING · 0 DONE" in three of four panes;
//   2. the bottom gap under the last message is a small fixed one;
//   3. an open, finished work card has no header ROW (the toggle sits in its first step's corner);
//   4. a short pane gets the compact composer.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const entries = vi.fn();
vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listSubagents: () => entries(),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentUsage: () => Promise.resolve(null),

}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));

import { SubagentStrip } from "@/components/claude/SubagentStrip";
import { useMessageStyleStore } from "@/stores/messageStyleStore";
import { useSubagentPanelStore } from "@/stores/subagentPanelStore";
import { isShortPane, SHORT_PANE_PX } from "@/lib/pane-density";
import { appCss } from "@/__tests__/helpers/app-css";

const src = (rel: string) => readFileSync(join(process.cwd(), "src", ...rel.split("/")), "utf8");

beforeEach(() => {
  entries.mockResolvedValue([]);
  window.localStorage.clear();
  useSubagentPanelStore.setState({ collapsedBySession: {} });
});
afterEach(cleanup);

// T1841 (owner s849 14:05) reversed point 1; T1873 (owner s851 09:45, s852 13:36 screenshot)
// reverses it back: a session that started no subagent shows NO strip, folded or not.
describe("1. at 0 subagents there is no strip (T1873, was T1841's thin row)", () => {
  for (const collapsed of [true, false]) {
    it(`renders nothing (fold ${collapsed ? "on" : "off"})`, async () => {
      useMessageStyleStore.setState({ subagentsCollapsed: collapsed });
      render(<SubagentStrip messages={[]} sessionId="s1" />);
      await waitFor(() => expect(entries).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 0));
      expect(screen.queryByTestId("subagent-strip-collapsed")).toBeNull();
      expect(screen.queryByTestId("subagents-fold")).toBeNull();
    });
  }
});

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
    expect(appCss()).toMatch(/\.lc-pane\[data-short\] \.lc-input-hint \.lc-hint-long \{ display: inline; \}/);
  });
  // B3 -> B28: jsdom has no layout, so the geometry (every footer inside its pane, one line, the
  // composers of a row aligned) is asserted by the render gate states `52-b3-five-pane-mixed-footer`
  // and `71-b28-footer-one-line-4-panes`. This pins the rule that makes it hold: the statusline never
  // wraps (the capped column's `flex-wrap` rule is gone) and its collapse rules measure the column.
  it("B28: the statusline never wraps; its collapse rules key on the content column", () => {
    const css = appCss();
    expect(css).not.toMatch(/\.lc-content-col--capped \.lc-pane-status \{[^}]*flex-wrap: wrap/);
    expect(css).toMatch(/\.lc-content-col \{ container: lc-col \/ inline-size; \}/);
    expect(css).toMatch(/@container lc-col \(max-width: 640px\) \{\s*\.lc-pane-status \.lc-branch \.git-status \{ display: none; \}/);
  });
});
