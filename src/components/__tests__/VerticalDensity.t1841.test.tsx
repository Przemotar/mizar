// @vitest-environment jsdom
//
// T1841 (owner s849 13:31: "with four panes stacked there is still little room for the sessions").
// Measured on the audit instance in REAL states (results/2026-09-23-L3-s849/density): 79.9 % idle,
// 71.1 % with a running turn, 61.0 % with a running turn and the folded subagent panel. Scope after
// his 14:01-14:05 corrections: the TIP line hidden by default, the subagent strip ONE thin row
// that is always there (also at 0), its two count chips in one style, the host note a top-bar chip
// (tested in DirectHostBanner.action), the working line and the statusline unchanged. The ratio
// itself is measured on the audit instance (jsdom has no layout).

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, cleanup } from "@testing-library/react";

const entries = vi.fn();
vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listSubagents: () => entries(),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentUsage: () => Promise.reject("no usage"),
}));

import { SubagentStrip } from "@/components/claude/SubagentStrip";
import { useSubagentPanelStore } from "@/stores/subagentPanelStore";

afterEach(cleanup);
beforeEach(() => {
  useSubagentPanelStore.setState({ collapsedBySession: { s1: true } });
  entries.mockResolvedValue([]);
});

const css = readFileSync(join(__dirname, "..", "..", "styles.css"), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, `rule ${selector}`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
};

describe("T1841 - the subagent strip is one thin row", () => {
  it("~30 px: 24 px head, 3 px margins (was a 32 px head with 6 px margins)", () => {
    expect(rule(".lc-subagents-collapsed")).toMatch(/margin: 3px 0;/);
    expect(rule(".lc-subagents-collapsed .lc-subagents-head")).toMatch(/min-height: 24px;/);
  });
});

describe("T1841 - the two count chips share ONE style", () => {
  it("both chips carry the same classes and a dot slot; done's dot is static", async () => {
    // T1873: the strip shows only once the session has a subagent (one quiet one, 2 h ago).
    entries.mockResolvedValue([
      {
        agent_id: "old1",
        tool_use_id: "toolu_old1",
        agent_type: "general-purpose",
        description: "old",
        model: "opus",
        spawn_depth: 1,
        last_activity_ms: Date.now() - 2 * 3_600_000,
        first_activity_ms: Date.now() - 2 * 3_600_000 - 60_000,
        has_transcript: true,
        last_line: "Bash",
        stopped_by_user: false,
      },
      // B585 (24b): a zero running count is not drawn - one agent writing now shows the chip
      {
        agent_id: "live1",
        tool_use_id: "toolu_live1",
        agent_type: "general-purpose",
        description: "live",
        model: "opus",
        spawn_depth: 1,
        last_activity_ms: Date.now() - 1_000,
        first_activity_ms: Date.now() - 60_000,
        has_transcript: true,
        last_line: "Bash",
        stopped_by_user: false,
      },
    ]);
    render(<SubagentStrip messages={[]} sessionId="s1" />);
    const running = await screen.findByTestId("subagents-count-running");
    const done = screen.getByTestId("subagents-count-done");
    // L004 finding 7: both are the shared status Chip; only the live one adds is-active.
    expect(running.className.replace(" is-active", "")).toBe(done.className);
    expect(running.querySelector(".lc-dot")).not.toBeNull();
    expect(done.querySelector(".lc-dot.lc-dot--done")).not.toBeNull();
  });

  it("the head's chip rule outranks the generic `.lc-chip` and fixes height, weight and figures", () => {
    const r = rule(".lc-subagents-head .lc-chip--count");
    for (const decl of ["height: 18px;", "min-height: 18px;", "padding: 0 6px;", "font-size: 11px;", "font-weight: 590;", "font-variant-numeric: tabular-nums;", "align-items: center;"]) {
      expect(r).toContain(decl);
    }
    expect(rule(".lc-subagents-head .lc-chip--count .lc-dot--done")).toMatch(/animation: none;/);
  });
});

const src = (p: string) => readFileSync(join(__dirname, "..", "..", p), "utf8");

describe("T1841 - one set of column edges (owner 14:08)", () => {
  it("the tokens: left inset, the scrollbar lane, right = left + lane", () => {
    const at = css.indexOf(".lc-pane {\n  --lc-col-pad-l");
    expect(at).toBeGreaterThan(-1);
    const r = css.slice(at, css.indexOf("}", at));
    expect(r).toContain("--lc-col-pad-l: 18px;");
    expect(r).toContain("--lc-col-gutter: 10px;");
    expect(r).toContain("--lc-col-pad-r: calc(var(--lc-col-pad-l) + var(--lc-col-gutter));");
    // the gutter token IS the scrollbar's width
    expect(rule("::-webkit-scrollbar")).toContain("width: 10px;");
  });

  it("the conversation, the subagent strip, the composer and the statusline all resolve to them", () => {
    const sv = src("components/stream-view/StreamView.tsx");
    // conversation: the scroller's inset + its always-reserved scrollbar lane
    expect(sv).toContain('padding: "12px var(--lc-col-pad-l) 8px var(--lc-col-pad-l)"');
    expect(sv).toContain('scrollbarGutter: "stable"');
    // subagent strip (the pinned area under the scroller)
    expect(sv).toContain('padding: "0 var(--lc-col-pad-r) 0 var(--lc-col-pad-l)"');
    // composer + statusline live in the content column, which carries the same insets
    expect(css).toContain(
      ".lc-content-col { box-sizing: border-box; padding-left: var(--lc-col-pad-l); padding-right: var(--lc-col-pad-r); }",
    );
    // the input box sits on the column's edges (no side padding of its own) - in BOTH sheets: the
    // skin in shell.css loads later and its 12 px side padding put the box 12 px inside at 1 pane
    expect(rule(".lc-pane-input")).toMatch(/padding: 8px 0;/);
    expect(src("shell.css")).toContain(".lc-pane-input { background: var(--bg-base); padding: 8px 0 12px; border-top: 0; }");
    // capped: the column adds the insets back, so its inner box is the conversation's capped box
    expect(src("components/pane/ContentWidthColumn.tsx")).toContain(
      "maxWidth: `calc(${CONTENT_MAX_WIDTH}px + var(--lc-col-pad-l) + var(--lc-col-pad-r))`",
    );
  });
});
