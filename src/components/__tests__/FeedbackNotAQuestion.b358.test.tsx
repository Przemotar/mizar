// @vitest-environment jsdom
//
// B358 (c) (owner's pick 2026-11-01): the /feedback screen he opened himself by its slash command
// is not Claude Code asking him - like /usage (B323) and /plugin (B324) it holds the screen (a
// drained CR would land in it) but there is no "question", no warmth, no decision sound. Its own
// history screen draws a numbered prompt (`❯ 1. This session only`, B149 / B408), which made the
// poller's `ownScreenAsks` read it as a question; only a menu drawn BESIDE it may still ask.
//
// FAILS BEFORE: `setFeedbackTui` always set a non-report menu (asksDecision true), and the history
// screen's own rows tripped `ownScreenAsks`.
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { renderHook, act, cleanup } from "@testing-library/react";
import { useTuiScreenState } from "../stream-view/use-tui-screen-state";
import { useSessionRows } from "../sidebar/SidebarSessions";
import { usePaneActivityStore, asksDecision } from "@/stores/paneActivityStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { statusSlots } from "@/lib/status-api";
import { ownScreenAsks } from "@/components/terminal/PtyLiveStatus";
import { parseFeedbackTui, withoutFeedbackRows, type FeedbackTuiScreen } from "@/lib/pty-feedback-tui";

afterEach(cleanup);

const TAB = { tabId: "t1", agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {} } as unknown as Tab;

// Mock screens in Claude Code's own layout (pty-feedback-tui.ts header, measured on 2.1.296).
const RULE = "─".repeat(100);
const HISTORY_SCREEN = [
  "⏺ The alpha build is green.",
  "",
  "✻ Baked for 3s · done 10:02 AM",
  RULE,
  "",
  "   Submit feedback / bug report",
  "   How much session history should we include?",
  "   ❯ 1. This session only",
  "     2. This session + the last 24 hours",
  "     3. This session + the last 7 days",
  "   Enter to choose · Esc to cancel",
];
const DRAFTS_SCREEN = [
  RULE,
  "   Feedback drafts",
  "     This session",
  "   ❯ Beta pane title flickers ·   bug · 2d · /mock/beta",
  "     + Write new feedback",
  "   Drafts live only on this machine and are never sent without you.",
  "   Enter to review · d to discard · Esc to close",
];
const REAL_MENU = [" Do you want to proceed?", " > 1. Yes", "   2. No", " Esc to cancel"];

beforeEach(() => {
  useTabsStore.setState({ tabs: [TAB], activeTabId: "t1" } as never);
  usePaneActivityStore.setState({ byTab: { t1: { lastActivityTs: 1, lastEndTurnTs: 1, lastUserInputTs: 0 } }, menuOpenByTab: {}, startupDialogByTab: {}, reportOnlyByTab: {} } as never);
});

function state() {
  const s = usePaneActivityStore.getState();
  const rows = renderHook(() => useSessionRows()).result.current;
  return {
    holds: Boolean(s.menuOpenByTab.t1),
    asks: asksDecision(s, "t1"),
    row: rows[0]?.attention?.why,
    rowLabel: rows[0]?.attention?.label,
    status: statusSlots([TAB], s.byTab, s.menuOpenByTab, "t1", Date.now(), s.reportOnlyByTab)[0]?.state,
  };
}

/** What the poller does: parse, then flag a menu drawn beside the screen's own rows. */
function poll(lines: string[]): FeedbackTuiScreen | null {
  const parsed = parseFeedbackTui(lines);
  return parsed && ownScreenAsks(withoutFeedbackRows(lines, parsed)) ? { ...parsed, asks: true } : parsed;
}

describe("B358 (c) - the /feedback screen he opened is not a question", () => {
  it.each([
    ["history", HISTORY_SCREEN],
    ["drafts", DRAFTS_SCREEN],
  ])("the %s screen holds the pane but asks nothing", (kind, lines) => {
    const screen = poll(lines);
    expect(screen?.kind).toBe(kind);
    expect(screen?.asks).toBeUndefined();
    const { result } = renderHook(() => useTuiScreenState({ tab: TAB }));
    act(() => result.current.setFeedbackTui(screen));
    const s = state();
    expect(s.holds).toBe(true);
    expect(s.asks).toBe(false);
    expect(s.row).not.toBe("decision");
    expect(s.rowLabel ?? "").not.toMatch(/question/);
    expect(s.status).not.toBe("asking");
  });

  it("the history screen's own numbered rows read as a question without the exemption", () => {
    // The trap B358 (c) is about: ownScreenAsks alone holds on the screen's own prompt.
    expect(ownScreenAsks(HISTORY_SCREEN)).toBe(true);
    expect(ownScreenAsks(withoutFeedbackRows(HISTORY_SCREEN, parseFeedbackTui(HISTORY_SCREEN)!))).toBe(false);
  });

  it("a real menu drawn with the /feedback screen keeps the question", () => {
    const screen = poll([...HISTORY_SCREEN, ...REAL_MENU]);
    expect(screen?.asks).toBe(true);
    const { result } = renderHook(() => useTuiScreenState({ tab: TAB }));
    act(() => result.current.setFeedbackTui(screen));
    expect(asksDecision(usePaneActivityStore.getState(), "t1")).toBe(true);
  });

  it("closing the /feedback screen clears both flags", () => {
    const { result } = renderHook(() => useTuiScreenState({ tab: TAB }));
    act(() => result.current.setFeedbackTui(poll(HISTORY_SCREEN)));
    act(() => result.current.setFeedbackTui(null));
    const s = usePaneActivityStore.getState();
    expect(s.menuOpenByTab.t1).toBeUndefined();
    expect(s.reportOnlyByTab.t1).toBeUndefined();
  });
});
