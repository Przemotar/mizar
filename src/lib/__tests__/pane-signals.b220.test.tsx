// @vitest-environment jsdom
//
// B220 (B217 review leftovers):
//  - one shared clock: every surface that ages a pane's state gets the same `now` on a tick
//    (FAILS BEFORE: the pane header ticked at 750 ms and the left panel's rows at 1 s, each reading
//    Date.now() on its own);
//  - seen is marked by store subscriptions, not during a render (FAILS BEFORE: no subscription
//    existed - only PaneShell's render called noteSeen);
//  - a closed tab's seen / reply / warmth entries are pruned (FAILS BEFORE: the maps only grew).
// B241 (owner 2026-10-19, "scroll, click or key"): seen is a scroll, press or key inside the pane;
// being the active pane of a focused window no longer counts, nor does focus moving into it
// (FAILS BEFORE: a turn ending in the active pane was marked seen at once, so it never stood out).

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act, cleanup } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn() }));

import { CLOCK_MS, useSharedNow } from "@/lib/shared-clock";
import { installSeenTracking } from "@/lib/seen-tracking";
import { __paneSignalMapSizes, noteReply, noteSeen, seenAt, setWarmTrack } from "@/stores/paneSignalStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { EMPTY_TRACK } from "@/lib/pane-warmth";

const tab = (tabId: string): Tab => ({ tabId, agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {} });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** How far past the whole second the clock aims. */
const SLACK = 2;

describe("B220 - one shared clock", () => {
  // the tick lands up to 2 ms after the next whole second: begun within the first 2 ms of one, it came
  // after the advanced span (red once on a runner)
  it.each([0, 1, 500, 999])("two readers on different surfaces see the same now after a tick (begun %i ms into a second)", (ms) => {
    vi.useFakeTimers();
    vi.setSystemTime(Math.floor(Date.now() / 1000) * 1000 + ms);
    const seen: Record<string, number> = {};
    function Reader({ name }: { name: string }) {
      seen[name] = useSharedNow();
      return null;
    }
    render(
      <>
        <Reader name="header" />
        <Reader name="row" />
      </>,
    );
    vi.setSystemTime(Date.now() + 5000);
    act(() => {
      vi.advanceTimersByTime(CLOCK_MS + SLACK);
    });
    expect(seen.header).toBe(seen.row);
    // B451: the tick lands just after a whole second, somewhere inside the advanced span
    expect(seen.header).toBeGreaterThan(Date.now() - CLOCK_MS - SLACK);
    expect(seen.header).toBeLessThanOrEqual(Date.now());
  });

  it("B451: ticks once a second, just after each whole second, so an 'Ns' label advances by exactly one", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000_300); // 300 ms into a second
    const startedAt = 1_000_000_000 - 4_400;
    const labels: number[] = [];
    const ticks: number[] = [];
    function Reader() {
      const now = useSharedNow();
      ticks.push(now);
      labels.push(Math.floor((now - startedAt) / 1000));
      return null;
    }
    render(<Reader />);
    // one act per second: inside a single act React would batch every tick into one render
    for (let i = 0; i < 5; i++) act(() => void vi.advanceTimersByTime(CLOCK_MS));
    const after = ticks.slice(-5);
    for (const t of after) expect(t % 1000).toBeLessThan(10);
    const shown = labels.slice(-5);
    expect(shown.slice(1).map((v, i) => v - shown[i]!)).toEqual([1, 1, 1, 1]);
  });

  it("a reader switched off does not tick", () => {
    vi.useFakeTimers();
    let renders = 0;
    function Off() {
      useSharedNow(false);
      renders++;
      return null;
    }
    render(<Off />);
    const before = renders;
    act(() => {
      vi.advanceTimersByTime(CLOCK_MS * 3);
    });
    expect(renders).toBe(before);
  });
});

describe("B241 - seen is a scroll, press or key inside the pane", () => {
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    installSeenTracking();
  });

  /** A pane root with its conversation and input, as PaneShell marks it. */
  const pane = (tabId: string) => {
    const root = document.createElement("div");
    root.setAttribute("data-pane-tab", tabId);
    root.innerHTML = `<div class="conv">text</div><textarea></textarea>`;
    document.body.appendChild(root);
    return root;
  };

  it("a turn ending in the active pane of a focused window is NOT marked seen", () => {
    useTabsStore.setState({ tabs: [tab("a1"), tab("a2")], activeTabId: "a1" });
    const t = Date.now() + 10;
    vi.spyOn(Date, "now").mockReturnValue(t);
    usePaneActivityStore.setState((s) => ({ byTab: { ...s.byTab, a1: { lastActivityTs: t, lastEndTurnTs: t, lastUserInputTs: t - 5000 } } }));
    expect(seenAt("a1")).toBe(0);
  });

  it("a wheel scroll over the pane marks it seen", () => {
    const root = pane("w1");
    root.querySelector(".conv")!.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 }));
    expect(seenAt("w1")).toBeGreaterThan(0);
  });

  it("a press in the pane (its input or its conversation) marks it seen", () => {
    const root = pane("p1");
    root.querySelector("textarea")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(seenAt("p1")).toBeGreaterThan(0);
  });

  it("a key typed in the pane marks it seen; focus moving into it does not", () => {
    const root = pane("k1");
    const box = root.querySelector("textarea")!;
    box.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(seenAt("k1")).toBe(0);
    box.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "a" }));
    expect(seenAt("k1")).toBeGreaterThan(0);
  });
});

describe("B220 - a closed tab's entries are pruned", () => {
  it("closeTab drops the seen, reply and warmth entries", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    installSeenTracking();
    useTabsStore.setState({ tabs: [tab("c1"), tab("c2")], activeTabId: "c1" });
    noteSeen("c1");
    noteReply("c1");
    setWarmTrack("c1", { ...EMPTY_TRACK, lastArrivalAt: 1 });
    expect(seenAt("c1")).toBeGreaterThan(0);
    const sizes = __paneSignalMapSizes();
    await useTabsStore.getState().closeTab("c1");
    expect(seenAt("c1")).toBe(0);
    const after = __paneSignalMapSizes();
    expect(after.reply).toBe(sizes.reply - 1);
    expect(after.warm).toBe(sizes.warm - 1);
  });
});

describe("B241 - a pick-up re-renders its readers at once", () => {
  it("the first mark after a quiet second bumps the pane's version; a continuous scroll does not", async () => {
    const { useSeenVersionStore, SEEN_PICKUP_GAP_MS } = await import("@/stores/paneSignalStore");
    const v = () => useSeenVersionStore.getState().v.v1 ?? 0;
    const t = 1_900_000_000_000;
    noteSeen("v1", t);
    expect(v()).toBe(1);
    noteSeen("v1", t + 100); // the same scroll
    expect(v()).toBe(1);
    noteSeen("v1", t + 100 + SEEN_PICKUP_GAP_MS + 1); // a new pick-up
    expect(v()).toBe(2);
  });
});
