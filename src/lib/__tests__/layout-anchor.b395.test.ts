// @vitest-environment jsdom
//
// B395 (owner 2026-11-01: "minimizing or maximizing takes several seconds"): a window maximize with
// four panes following their ends ran each pane's settle (six steps) as a scroll to the last row,
// each a Virtuoso state change and a synchronous React commit that forced the next pane's layout.
// A follower already at the end has nothing to move; one that is not is still taken there. And a
// pane re-renders for its width only when the width changes the side panel's mode.
import { describe, it, expect, afterEach, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { VirtuosoHandle } from "react-virtuoso";
import { isAtEnd, __scrollParts } from "@/components/claude/messages/transcript-scroll";
import { REPO_STACK_PX, SIDE_PANEL_OVERLAY_PX, sameSidePanelModes } from "@/lib/narrow-layout";

let observed: (() => void) | null = null;
class FakeResizeObserver {
  constructor(cb: () => void) {
    observed = cb;
  }
  observe() {}
  disconnect() {}
}

/** A scroller of 4000 px whose width and scrollTop the test sets. */
function scroller(top: number) {
  const el = document.createElement("div");
  const st = { top, w: 900, h: 600 };
  Object.defineProperty(el, "scrollTop", { get: () => st.top, set: (v: number) => void (st.top = v), configurable: true });
  Object.defineProperty(el, "scrollHeight", { get: () => 4000, configurable: true });
  Object.defineProperty(el, "clientHeight", { get: () => st.h, configurable: true });
  Object.defineProperty(el, "clientWidth", { get: () => st.w, configurable: true });
  el.getBoundingClientRect = () => ({ top: 0, bottom: st.h }) as DOMRect;
  el.scrollTo = (() => {}) as typeof el.scrollTo;
  document.body.appendChild(el);
  return { el, st };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("B395: a follower's settle after a width change", () => {
  it("at the end: no scroll to the last row (no list re-render per settle step)", () => {
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const { el, st } = scroller(3400);
    const scrollToIndex = vi.fn();
    const ref = { current: { scrollToIndex } as unknown as VirtuosoHandle };
    renderHook(() => __scrollParts.useLayoutAnchor(el, ref, { current: true }));
    st.w = 1300;
    observed?.();
    vi.advanceTimersByTime(1500);
    expect(isAtEnd(el)).toBe(true);
    expect(scrollToIndex).not.toHaveBeenCalled();
  });
  // E11 / B640: within a screen of the end the last row is drawn and measured - one scroll to the end
  // (the last row aligned first stopped 8 px short of the footer: two scrolls, two list renders)
  it("off the end by less than a screen (the content re-wrapped taller): one scroll to the end", () => {
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const { el, st } = scroller(3000);
    const scrollTo = vi.fn();
    el.scrollTo = scrollTo as unknown as typeof el.scrollTo;
    const scrollToIndex = vi.fn();
    const ref = { current: { scrollToIndex } as unknown as VirtuosoHandle };
    renderHook(() => __scrollParts.useLayoutAnchor(el, ref, { current: true }));
    st.w = 600;
    observed?.();
    vi.advanceTimersByTime(1500);
    expect(scrollTo).toHaveBeenCalledWith({ top: 4000 });
    expect(scrollToIndex).not.toHaveBeenCalled();
  });
  it("off the end by more than a screen: taken to the last row first (its heights may be estimates)", () => {
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const { el, st } = scroller(2000);
    const scrollToIndex = vi.fn();
    const ref = { current: { scrollToIndex } as unknown as VirtuosoHandle };
    renderHook(() => __scrollParts.useLayoutAnchor(el, ref, { current: true }));
    st.w = 600;
    observed?.();
    vi.advanceTimersByTime(1500);
    expect(scrollToIndex).toHaveBeenCalledWith({ index: "LAST", align: "end" });
  });
});

/** Frames that run only when the test flushes them (a hidden page runs none). */
function manualFrames() {
  const q = new Map<number, FrameRequestCallback>();
  let n = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    q.set(++n, cb);
    return n;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => void q.delete(id));
  return {
    pending: () => q.size,
    flush: () => {
      const cbs = [...q.values()];
      q.clear();
      cbs.forEach((cb) => cb(0));
    },
  };
}

/** 40 rows of 100 px under the scroller (the B363 test's shape). */
function withRows(el: HTMLElement, st: { top: number }) {
  for (let i = 0; i < 40; i++) {
    const row = document.createElement("div");
    row.setAttribute("data-index", String(i));
    row.getBoundingClientRect = () => ({ top: i * 100 - st.top, bottom: (i + 1) * 100 - st.top }) as DOMRect;
    el.appendChild(row);
  }
}

describe("B395 review: the settle steps in a hidden page and under his wheel", () => {
  afterEach(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  });
  it("hidden (no frames run): each step runs from its timer, nothing queues for the first visible frame", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const frames = manualFrames();
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    const { el, st } = scroller(2000); // more than a screen off: the last row first (B640)
    const scrollToIndex = vi.fn();
    const ref = { current: { scrollToIndex } as unknown as VirtuosoHandle };
    renderHook(() => __scrollParts.useLayoutAnchor(el, ref, { current: true }));
    st.w = 600;
    observed?.();
    vi.advanceTimersByTime(1500);
    expect(scrollToIndex).toHaveBeenCalled();
    expect(frames.pending()).toBe(0);
  });
  it("visible: the steps wait for a frame (the layout that frame does anyway)", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const frames = manualFrames();
    const { el, st } = scroller(2000); // more than a screen off: the last row first (B640)
    const scrollToIndex = vi.fn();
    const ref = { current: { scrollToIndex } as unknown as VirtuosoHandle };
    renderHook(() => __scrollParts.useLayoutAnchor(el, ref, { current: true }));
    st.w = 600;
    observed?.();
    vi.advanceTimersByTime(0);
    expect(scrollToIndex).not.toHaveBeenCalled();
    frames.flush();
    expect(scrollToIndex).toHaveBeenCalledTimes(1);
  });
  it("his upward wheel cancels a correction already queued for the next frame", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const frames = manualFrames();
    const { el, st } = scroller(950);
    withRows(el, st);
    renderHook(() => __scrollParts.useLayoutAnchor(el, { current: null }));
    st.h -= 171;
    observed?.();
    vi.advanceTimersByTime(0);
    expect(frames.pending()).toBe(1);
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
    expect(frames.pending()).toBe(0);
    vi.advanceTimersByTime(1500);
    frames.flush();
    expect(st.top).toBe(950);
  });
});

describe("B395: the pane's width is state only across a side-panel breakpoint", () => {
  it("the same mode for both stacks keeps the width", () => {
    expect(sameSidePanelModes(500, 700)).toBe(true);
    expect(sameSidePanelModes(1000, 2000)).toBe(true);
  });
  it("crossing the rail's or the repo view's breakpoint changes it", () => {
    expect(sameSidePanelModes(SIDE_PANEL_OVERLAY_PX - 10, SIDE_PANEL_OVERLAY_PX + 10)).toBe(false);
    const repo = SIDE_PANEL_OVERLAY_PX + REPO_STACK_PX - 300;
    expect(sameSidePanelModes(repo - 10, repo + 10)).toBe(false);
  });
  it("an unmeasured pane (0) and a column-wide one share a mode, an overlay-narrow one does not", () => {
    expect(sameSidePanelModes(0, 2000)).toBe(true);
    expect(sameSidePanelModes(0, 400)).toBe(false);
  });
});
