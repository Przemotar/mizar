// @vitest-environment jsdom
//
// B183 batch 1 (docs/redesign/b183/SPEC.md items 1-3): the pane root carries each one-shot moment
// only on a LIVE change - never on a mount, never under Motion Off.
// FAILS BEFORE: no data-attn-end, no data-warm="leave", no data-land; the arrival was B133's amber
// flash on a new / restored pane only (a keyboard jump got nothing).

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  notifyPaneReady: vi.fn(async () => undefined),
  writeSession: vi.fn(async () => undefined),
  detachTabToWindow: vi.fn(async () => undefined),
}));
vi.mock("../stream-view/StreamView", () => ({ StreamView: () => <div data-testid="stub-stream" /> }));
vi.mock("../pane-input/PaneInput", () => ({ PaneInput: () => <div data-testid="stub-composer" /> }));
vi.mock("../pane/PaneStatusline", () => ({ PaneStatusline: () => <div data-testid="stub-statusbar" /> }));
vi.mock("../pane/SidePanelStack", () => ({ SidePanelStack: () => null }));

import { PaneShell } from "../pane/PaneShell";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useWindowFocusStore } from "@/stores/windowFocusStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { noteSeen } from "@/stores/paneSignalStore";

const tab = (tabId: string): Tab => ({
  tabId,
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: `sess-${tabId}`, working_dir: "/mock/repo", agent_id: "alpha" } as Tab["session"],
});
const root = (tabId: string) => document.querySelector(`.lc-pane[data-pane-tab="${tabId}"]`) as HTMLElement;
const pane = (t: Tab, isActive: boolean) => <PaneShell tab={t} agent={undefined} cliOptions={null} isActive={isActive} />;

const working = (id: string) => {
  const now = Date.now();
  usePaneActivityStore.setState((s) => ({ byTab: { ...s.byTab, [id]: { lastActivityTs: now - 100, lastEndTurnTs: 0, lastUserInputTs: now - 5000 } } }));
};
const finished = (id: string) => {
  const now = Date.now();
  usePaneActivityStore.setState((s) => ({ byTab: { ...s.byTab, [id]: { lastActivityTs: now - 3000, lastEndTurnTs: now - 3000, lastUserInputTs: now - 8000 } } }));
};
const unseenTurn = (id: string) => {
  const now = Date.now();
  usePaneActivityStore.setState((s) => ({ byTab: { ...s.byTab, [id]: { lastActivityTs: now - 120_000, lastEndTurnTs: now - 120_000, lastUserInputTs: now - 125_000 } } }));
};

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-motion");
  useWindowFocusStore.setState({ focused: true });
  useTabsStore.setState({ tabs: [], arrivedTabId: null, arrivedSeq: 0, activeTabId: null });
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-motion");
});

describe("B183 (2) - the turn ends: the working loops cross-fade out", () => {
  it("working -> finished, live: data-attn-end for the fade, then gone", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      working("t1");
      const t = tab("t1");
      render(pane(t, true));
      expect(root("t1").getAttribute("data-attn")).toBe("working");
      expect(root("t1").hasAttribute("data-attn-end")).toBe(false);
      act(() => finished("t1"));
      expect(root("t1").getAttribute("data-attn")).not.toBe("working");
      expect(root("t1").getAttribute("data-attn-end")).toBe("1");
      act(() => vi.advanceTimersByTime(300));
      expect(root("t1").hasAttribute("data-attn-end")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a pane MOUNTED with its turn already over: nothing", () => {
    finished("t2");
    render(pane(tab("t2"), true));
    expect(root("t2").hasAttribute("data-attn-end")).toBe(false);
  });

  it("an Esc interrupt: a cut", () => {
    working("t3");
    render(pane(tab("t3"), true));
    act(() => {
      window.dispatchEvent(new CustomEvent("lc-interrupt-sent", { detail: { sessionId: "sess-t3" } }));
    });
    act(() => finished("t3"));
    expect(root("t3").hasAttribute("data-attn-end")).toBe(false);
  });

  it("Motion Off: a cut", () => {
    document.documentElement.setAttribute("data-motion", "off");
    working("t4");
    render(pane(tab("t4"), true));
    act(() => finished("t4"));
    expect(root("t4").hasAttribute("data-attn-end")).toBe(false);
  });
});

describe("B183 (3) - the warm glow melts when he picks the pane up", () => {
  // B241: being the active pane no longer picks it up - a press in it does (noteSeen), which also
  // makes it the active pane
  it("warm -> he presses in the pane: data-warm='leave' with the warmth it had, then plain", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      unseenTurn("m1");
      const t = tab("m1");
      const { rerender } = render(pane(t, false));
      expect(root("m1").getAttribute("data-warm")).toBe("settled");
      noteSeen("m1", Date.now() + 1);
      rerender(pane(t, true));
      expect(root("m1").getAttribute("data-warm")).toBe("leave");
      expect(root("m1").getAttribute("data-warm-kind")).toBe("your-turn");
      expect(root("m1").style.getPropertyValue("--warm-settle")).toBe("1");
      act(() => vi.advanceTimersByTime(400));
      expect(root("m1").hasAttribute("data-warm")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a question answered while he is NOT in the pane goes plain at once (no melt)", () => {
    const now = Date.now();
    usePaneActivityStore.setState((s) => ({
      byTab: { ...s.byTab, m2: { lastActivityTs: now - 60_000, lastEndTurnTs: now - 60_000, lastUserInputTs: now - 65_000 } },
      menuOpenByTab: { ...s.menuOpenByTab, m2: true },
    }));
    const t = tab("m2");
    render(pane(t, false));
    expect(root("m2").getAttribute("data-warm-kind")).toBe("question");
    // answered from elsewhere, and seen meanwhile: plain, not the maintainer's pick-up
    act(() => usePaneActivityStore.setState((s) => ({ menuOpenByTab: { ...s.menuOpenByTab, m2: false } })));
    expect(root("m2").getAttribute("data-warm")).not.toBe("leave");
  });

  it("Motion Off: straight to plain", () => {
    document.documentElement.setAttribute("data-motion", "off");
    unseenTurn("m3");
    const t = tab("m3");
    const { rerender } = render(pane(t, false));
    noteSeen("m3", Date.now() + 1);
    rerender(pane(t, true));
    expect(root("m3").hasAttribute("data-warm")).toBe(false);
  });
});

describe("B183 (1) - the landing light", () => {
  it("a jump (landOn) lights the pane; a second jump replays it with the other face", () => {
    finished("l1");
    const t = tab("l1");
    useTabsStore.setState({ tabs: [t] });
    noteSeen("l1", Date.now() + 1); // B241: a seen pane (an unseen one is warm, which has no light)
    render(pane(t, true));
    expect(root("l1").classList.contains("lc-pane-arrived")).toBe(false);
    act(() => useTabsStore.getState().landOn("l1"));
    expect(root("l1").classList.contains("lc-pane-arrived")).toBe(true);
    const first = root("l1").getAttribute("data-land");
    act(() => useTabsStore.getState().landOn("l1"));
    expect(root("l1").getAttribute("data-land")).not.toBe(first);
  });

  it("a mouse click into a pane (setActive) gets none", () => {
    finished("l2");
    const t = tab("l2");
    useTabsStore.setState({ tabs: [t] });
    render(pane(t, false));
    act(() => useTabsStore.getState().setActive("l2"));
    expect(root("l2").classList.contains("lc-pane-arrived")).toBe(false);
    expect(root("l2").hasAttribute("data-land")).toBe(false);
  });

  it("a warm pane shows only its warmth, never the light as well", () => {
    unseenTurn("l3");
    const t = tab("l3");
    useTabsStore.setState({ tabs: [t] });
    render(pane(t, false));
    act(() => useTabsStore.getState().landOn("l3"));
    expect(root("l3").getAttribute("data-warm")).toBe("settled");
    expect(root("l3").classList.contains("lc-pane-arrived")).toBe(false);
  });
});
