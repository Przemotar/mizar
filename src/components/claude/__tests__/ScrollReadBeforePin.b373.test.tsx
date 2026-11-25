// @vitest-environment jsdom
//
// B373: the follow-the-end read waits for the frame (one layout read per frame, not one per scroll
// event). rAF callbacks run in the order they were asked for, so a pin asked for BEFORE the frame's
// scroll ran before that read and pulled him back to the end on a scroll up that no wheel / key /
// scrollbar gesture marked (a text selection dragged above the transcript, touch, autoscroll). Each
// pin now settles the pending read first and steps aside. B480: such a scroll starts with his pointer
// on the transcript; a move up with no hand on it at all is the page's, and keeps following.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { VirtuosoHandle } from "react-virtuoso";
import { __scrollParts } from "@/components/claude/messages/transcript-scroll";

let frames: Array<{ id: number; cb: FrameRequestCallback }> = [];
let nextId = 1;
let roCallbacks: Array<() => void> = [];

function runFrame() {
  const due = frames;
  frames = [];
  for (const f of due) f.cb(0);
}

class FakeResizeObserver {
  constructor(cb: () => void) {
    roCallbacks.push(cb);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

function makeScroller(top: number, height: number, client: number) {
  const el = document.createElement("div");
  const geo = { top, height, client };
  Object.defineProperty(el, "scrollTop", { get: () => geo.top, set: (v: number) => { geo.top = v; }, configurable: true });
  Object.defineProperty(el, "scrollHeight", { get: () => geo.height, configurable: true });
  Object.defineProperty(el, "clientHeight", { get: () => geo.client, configurable: true });
  Object.defineProperty(el, "clientWidth", { get: () => 600, configurable: true });
  const scrollTo = vi.fn((opts: ScrollToOptions) => {
    geo.top = Math.min(opts.top ?? geo.top, geo.height - geo.client);
  });
  (el as unknown as { scrollTo: typeof scrollTo }).scrollTo = scrollTo;
  return { el, geo, scrollTo };
}

beforeEach(() => {
  frames = [];
  nextId = 1;
  roCallbacks = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = nextId++;
    frames.push({ id, cb });
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames = frames.filter((f) => f.id !== id);
  });
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function mount(el: HTMLElement, scrollToEndKey?: number) {
  const virtuosoRef = { current: null as VirtuosoHandle | null };
  const atBottomRef = { current: true };
  const props = { messages: [1] as unknown, unitCount: 1 };
  const hook = renderHook(
    (p: { messages: unknown; unitCount: number }) =>
      __scrollParts.useFollowEnd({
        virtuosoRef,
        atBottomRef,
        scrollParent: el,
        messages: p.messages,
        unitCount: p.unitCount,
        turnInProgress: true,
        scrollToEndKey,
      }),
    { initialProps: props },
  );
  // the mount's own stick-to-bottom pin (two frames), then a clean slate
  act(() => runFrame());
  act(() => runFrame());
  return { hook, atBottomRef };
}

describe("B373: a pin settles the frame's pending scroll read first", () => {
  it("control: at the end, a growth pin still pins", () => {
    const { el, scrollTo } = makeScroller(1000, 1800, 800);
    const { atBottomRef } = mount(el);
    scrollTo.mockClear();
    act(() => roCallbacks.forEach((cb) => cb()));
    act(() => runFrame());
    expect(atBottomRef.current).toBe(true);
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it("the growth pin (ResizeObserver) after a 200 px scroll up earlier in the same frame settles that read first and steps aside", () => {
    const { el, geo, scrollTo } = makeScroller(1000, 1800, 800);
    const { atBottomRef } = mount(el);
    scrollTo.mockClear();
    // B456: a frame runs its scroll events, then its animation frames, then its resize observations -
    // so the scroll up (a drag-select, touch: no wheel / key marks it) comes first, its read still
    // pending for the frame's rAF, and the observer's pin runs in the same frame after it.
    // B480: the drag-select / touch begins with the pointer on the transcript (his hand on it)
    act(() => {
      el.dispatchEvent(new Event("pointerdown"));
    });
    geo.top = 800;
    act(() => {
      el.dispatchEvent(new Event("scroll"));
    });
    act(() => roCallbacks.forEach((cb) => cb())); // the pin settles the pending read, then steps aside
    expect(atBottomRef.current).toBe(false);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(geo.top).toBe(800);
    act(() => runFrame()); // the read's own frame has nothing left to do
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("B456: the growth pin runs inside the observer's callback - no frame of its own (every streamed row paid one)", () => {
    const { el, geo, scrollTo } = makeScroller(1000, 1800, 800);
    const { atBottomRef } = mount(el);
    scrollTo.mockClear();
    geo.height = 1830; // a row landed: the list grew 30 px
    act(() => roCallbacks.forEach((cb) => cb()));
    // pinned synchronously: the frame that measured the growth paints the end, no rAF was asked for
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(geo.top).toBe(1030);
    expect(frames).toHaveLength(0);
    expect(atBottomRef.current).toBe(true);
  });

  it("the streaming pin (a messages change) asked for before the scroll up steps aside too", () => {
    const { el, geo, scrollTo } = makeScroller(1000, 1800, 800);
    const { hook, atBottomRef } = mount(el);
    scrollTo.mockClear();
    hook.rerender({ messages: [1, 2], unitCount: 2 }); // a record landed: the pin's two frames
    act(() => runFrame()); // the outer frame asks for the inner one
    act(() => {
      el.dispatchEvent(new Event("pointerdown")); // B480: his hand on the transcript
    });
    geo.top = 800;
    act(() => {
      el.dispatchEvent(new Event("scroll"));
    });
    act(() => runFrame()); // the inner pin runs before the read
    expect(atBottomRef.current).toBe(false);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(geo.top).toBe(800);
  });
});

describe("B456 review: a resumed pane streams with the observer's pin alone", () => {
  // The resume anchor (s813) stays armed until his first upward gesture - every pane opened by a
  // resume would otherwise keep the messages pin's two frames on every streamed row.
  it("resumed and at the end: a streamed row asks for no frame; the observer pins it", () => {
    const { el, geo, scrollTo } = makeScroller(1000, 1800, 800);
    const { hook, atBottomRef } = mount(el, 1); // scrollToEndKey: the resume anchor is armed
    frames = []; // the resume's own settle pins are not what this measures
    scrollTo.mockClear();
    hook.rerender({ messages: [1, 2], unitCount: 2 });
    expect(frames).toHaveLength(0);
    geo.height = 1830;
    act(() => roCallbacks.forEach((cb) => cb()));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(geo.top).toBe(1030);
    expect(atBottomRef.current).toBe(true);
    hook.unmount();
  });

  it("s813: resumed but flipped off the end by a late load, the messages pin still anchors over two frames", () => {
    const { el, geo, scrollTo } = makeScroller(1000, 1800, 800);
    const { hook, atBottomRef } = mount(el, 1);
    frames = [];
    scrollTo.mockClear();
    atBottomRef.current = false; // a late load's measure flipped the follow read mid-load
    geo.top = 600;
    hook.rerender({ messages: [1, 2], unitCount: 2 });
    expect(frames).toHaveLength(1);
    act(() => runFrame());
    act(() => runFrame());
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(geo.top).toBe(1000);
    hook.unmount();
  });
});
