// @vitest-environment jsdom
//
// B324 (b) (from the B320 builder, 2026-10-23): the /plugin screen he opens himself still read
// "question" with the waiting glow - B323 excluded only the /usage report. A screen he opened by a
// slash command is not Claude Code asking him: it holds the screen (a queued CR would land in it)
// but asks nothing. A prompt drawn on the same screen and a real menu still ask. (B358 c: the
// /feedback screen he opens himself no longer asks either - FeedbackNotAQuestion.b358.test.tsx.)
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderHook, act, cleanup } from "@testing-library/react";
import { useTuiScreenState } from "../stream-view/use-tui-screen-state";
import { useSessionRows } from "../sidebar/SidebarSessions";
import { usePaneActivityStore, asksDecision } from "@/stores/paneActivityStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { statusSlots } from "@/lib/status-api";
import { ownScreenAsks } from "@/components/terminal/PtyLiveStatus";
import type { PluginTuiScreen } from "@/lib/pty-plugin-tui";
import type { FeedbackTuiScreen } from "@/lib/pty-feedback-tui";

afterEach(cleanup);

const TAB = { tabId: "t1", agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {} } as unknown as Tab;
const PLUGIN = { tabs: [], heading: "Discover plugins (1/3)", rows: [], scopeMenu: false } as unknown as PluginTuiScreen;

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

describe("B324 (b) - the /plugin screen he opened is not a question", () => {
  it("holds the screen but asks nothing", () => {
    const { result } = renderHook(() => useTuiScreenState({ tab: TAB }));
    act(() => result.current.setPluginTui(PLUGIN));
    const s = state();
    expect(s.holds).toBe(true);
    expect(s.asks).toBe(false);
    expect(s.row).not.toBe("decision");
    expect(s.rowLabel ?? "").not.toMatch(/question/);
    expect(s.status).not.toBe("asking");
  });
  it("a prompt drawn with the /plugin screen keeps the question", () => {
    const { result } = renderHook(() => useTuiScreenState({ tab: TAB }));
    act(() => result.current.setPluginTui({ ...PLUGIN, asks: true }));
    expect(asksDecision(usePaneActivityStore.getState(), "t1")).toBe(true);
  });
  it("B358 (c): the /feedback form he opened asks nothing either", () => {
    const { result } = renderHook(() => useTuiScreenState({ tab: TAB }));
    act(() => result.current.setFeedbackTui({} as unknown as FeedbackTuiScreen));
    expect(asksDecision(usePaneActivityStore.getState(), "t1")).toBe(false);
  });
  it("closing it clears both flags", () => {
    const { result } = renderHook(() => useTuiScreenState({ tab: TAB }));
    act(() => result.current.setPluginTui(PLUGIN));
    act(() => result.current.setPluginTui(null));
    const s = usePaneActivityStore.getState();
    expect(s.menuOpenByTab.t1).toBeUndefined();
    expect(s.reportOnlyByTab.t1).toBeUndefined();
  });
});

const FIX = join(__dirname, "..", "..", "lib", "tui-fixtures");
const screen = (file: string) => {
  const all = readFileSync(join(FIX, file), "utf8").split(/\r?\n/);
  return all.slice(all.findIndex((l) => l.trim() === "---") + 1);
};

describe("B324 (b) - the poller flags a /plugin screen that has a prompt drawn with it", () => {
  it.each(["plugin-tui.txt", "plugin-tui-2.1.291.txt", "plugin-tui-2.1.303.txt"])("Claude Code's /plugin screen alone (%s) asks nothing", (f) => {
    expect(ownScreenAsks(screen(f))).toBe(false);
  });
  it("a numbered menu under the caret drawn with it asks", () => {
    expect(ownScreenAsks([...screen("plugin-tui-2.1.303.txt"), " ❯ 1. Yes", "   2. No"])).toBe(true);
  });
});

describe("B324 review - Windows draws the caret as '>'", () => {
  it("a numbered menu under a '>' caret drawn with the /plugin screen asks", () => {
    expect(ownScreenAsks([...screen("plugin-tui-2.1.303.txt"), " > 1. Yes", "   2. No"])).toBe(true);
  });
  it("Claude Code's Windows question menu (auq-menu.txt) asks", () => {
    expect(ownScreenAsks(screen("auq-menu.txt"))).toBe(true);
  });
});
