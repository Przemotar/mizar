// @vitest-environment jsdom
//
// B323 (Mac QA run C37): while Claude Code's read-only /usage report (also /cost: the same screen)
// is up as a card, the pane header and the left panel said "question" with the attention glow, as
// if he had to answer. The report holds the screen (a queued message must still wait: a CR would
// land in it), but it asks nothing. The /feedback screen and a question menu still do (B324: the
// /plugin screen no longer does).
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { renderHook, act, cleanup } from "@testing-library/react";
import { useTuiScreenState } from "../stream-view/use-tui-screen-state";
import { useSessionRows } from "../sidebar/SidebarSessions";
import { usePaneActivityStore, asksDecision } from "@/stores/paneActivityStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { statusSlots } from "@/lib/status-api";
import type { UsageTuiScreen } from "@/lib/pty-usage-tui";

afterEach(cleanup);

const TAB = { tabId: "t1", agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {} } as unknown as Tab;
const USAGE = { period: "7d", insights: [], tables: [], limits: [], stats: [], notes: [] } as unknown as UsageTuiScreen;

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

describe("B323 - the /usage report is not a question", () => {
  it("the usage card holds the screen but asks nothing", () => {
    const { result } = renderHook(() => useTuiScreenState({ tab: TAB }));
    act(() => result.current.setUsageTui(USAGE));
    const s = state();
    expect(s.holds).toBe(true);
    expect(s.asks).toBe(false);
    expect(s.row).not.toBe("decision");
    expect(s.rowLabel).not.toMatch(/question/);
    expect(s.status).not.toBe("asking");
  });
  // B324: the /plugin screen he opened himself asks nothing either (PluginNotAQuestion.b324.test.tsx).
  it("closing the report clears both flags", () => {
    const { result } = renderHook(() => useTuiScreenState({ tab: TAB }));
    act(() => result.current.setUsageTui(USAGE));
    act(() => result.current.setUsageTui(null));
    const s = usePaneActivityStore.getState();
    expect(s.menuOpenByTab.t1).toBeUndefined();
    expect(s.reportOnlyByTab.t1).toBeUndefined();
  });
  it("a menu set the old way (no report flag) is still a question", () => {
    usePaneActivityStore.setState({ menuOpenByTab: { t1: true } } as never);
    expect(asksDecision(usePaneActivityStore.getState(), "t1")).toBe(true);
  });
});

describe("B323 review - a report drawn with a menu is still a question", () => {
  it("a usage screen flagged as asking (a prompt drawn with it) keeps the question", () => {
    const { result } = renderHook(() => useTuiScreenState({ tab: TAB }));
    act(() => result.current.setUsageTui({ ...USAGE, asks: true }));
    expect(asksDecision(usePaneActivityStore.getState(), "t1")).toBe(true);
  });
});
