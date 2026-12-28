// @vitest-environment jsdom
//
// B183 batch 1, items 14, 19, 24: the reverse dock flight, the sidebar row that joins, the settle
// after the jump to the end - each only on its live change, none under Motion Off.
// FAILS BEFORE: restoring had no ghost (the chip just went), a new row had no enter, the jump had
// no settle.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { restoreFromDock } from "@/lib/dock-flight";
import { SessionList } from "@/components/sidebar/SessionList";
import { useSessionList } from "@/lib/session-list";
import { settleAfterJump, JUMP_SETTLE_PX } from "@/components/claude/messages/transcript-scroll";

const tab = (tabId: string, minimized = false): Tab => ({ tabId, agentId: "alpha", label: "alpha", status: "ready", overrides: {}, session: null, minimized });
const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

let rafQueue: FrameRequestCallback[] = [];
const flushFrames = () => {
  for (let i = 0; i < 3; i++) {
    const q = rafQueue;
    rafQueue = [];
    q.forEach((f) => f(0));
  }
};
const animate = vi.fn(() => ({ onfinish: null, oncancel: null }) as unknown as Animation);

beforeEach(() => {
  document.documentElement.removeAttribute("data-motion");
  rafQueue = [];
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => {
    rafQueue.push(f);
    return rafQueue.length;
  });
  animate.mockClear();
  (HTMLElement.prototype as unknown as { animate: unknown }).animate = animate;
  useTabsStore.setState({ tabs: [], arrivedTabId: null, arrivedSeq: 0, activeTabId: null });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-motion");
});

const mountDockAndPane = (id: string) => {
  const chip = document.createElement("span");
  chip.setAttribute("data-dock-tab", id);
  chip.getBoundingClientRect = () => box(20, 700, 120, 26);
  const pane = document.createElement("div");
  pane.setAttribute("data-pane-tab", id);
  pane.getBoundingClientRect = () => box(600, 40, 500, 400);
  document.body.append(chip, pane);
};

describe("B183 (14) - restore from the dock flies the pane back", () => {
  it("a ghost from the chip's rect to the pane's slot, one per pane", () => {
    useTabsStore.setState({ tabs: [tab("d1", true)] });
    mountDockAndPane("d1");
    restoreFromDock("d1");
    expect(useTabsStore.getState().tabs[0]!.minimized).toBe(false);
    flushFrames();
    const ghosts = document.querySelectorAll("[data-testid='dock-ghost-restore']");
    expect(ghosts.length).toBe(1);
    const frames = (animate.mock.calls[0] as unknown as [Keyframe[]])[0];
    // starts at the chip: the pane-sized ghost scaled to 120 / 500 and moved to the chip's corner
    expect(String(frames[0]!.transform)).toBe("translate(-580px, 660px) scale(0.24, 0.065)");
    expect(frames[frames.length - 1]!.opacity).toBe(0);
  });

  it("Motion Off: restored, no ghost", () => {
    document.documentElement.setAttribute("data-motion", "off");
    useTabsStore.setState({ tabs: [tab("d2", true)] });
    mountDockAndPane("d2");
    restoreFromDock("d2");
    flushFrames();
    expect(useTabsStore.getState().tabs[0]!.minimized).toBe(false);
    expect(document.querySelectorAll("[data-testid='dock-ghost-restore']").length).toBe(0);
  });

  it("a pane that is not minimized: focused, no ghost", () => {
    useTabsStore.setState({ tabs: [tab("d3")] });
    mountDockAndPane("d3");
    restoreFromDock("d3");
    flushFrames();
    expect(useTabsStore.getState().activeTabId).toBe("d3");
    expect(document.querySelectorAll("[data-testid='dock-ghost-restore']").length).toBe(0);
  });
});

describe("B183 (19) - a new row of the session list rises in", () => {
  const List = () => <SessionList list={useSessionList()} />;
  const rises = () => [...document.querySelectorAll<HTMLElement>(".lc-row")].map((r) => [r.dataset.row, r.classList.contains("lc-enter-rise")]);

  it("the row of a session opened now rises in; the rows already there do not, nor do those of a list drawn later", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      useTabsStore.setState({ tabs: [tab("r-a")] });
      vi.setSystemTime(Date.now() + 5000); // it has been open a while
      const { unmount } = render(<List />);
      expect(rises()).toEqual([["r-a", false]]);
      act(() => useTabsStore.setState({ tabs: [tab("r-a"), tab("r-b")] }));
      expect(rises()).toEqual([["r-a", false], ["r-b", true]]);
      unmount();
      vi.setSystemTime(Date.now() + 5000);
      render(<List />);
      expect(rises()).toEqual([["r-a", false], ["r-b", false]]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("B183 (24) - after the jump to the end the last screen settles up", () => {
  const scroller = () => {
    const el = document.createElement("div");
    el.appendChild(document.createElement("div"));
    return el;
  };
  it("one transform on the column, from 16 px below, 180 ms", () => {
    settleAfterJump(scroller());
    flushFrames();
    expect(animate).toHaveBeenCalledTimes(1);
    const [frames, opts] = animate.mock.calls[0] as unknown as [Keyframe[], KeyframeAnimationOptions];
    expect(frames[0]!.transform).toBe(`translateY(${JUMP_SETTLE_PX}px)`);
    expect(opts.duration).toBe(180);
  });
  it("Motion Off: none", () => {
    document.documentElement.setAttribute("data-motion", "off");
    settleAfterJump(scroller());
    flushFrames();
    expect(animate).not.toHaveBeenCalled();
  });
});
