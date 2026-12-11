// @vitest-environment jsdom
//
// B467 (report 2026-11-06-1251: sending a message left the view short of the end). A message of several
// lines shrinks the composer as it is sent: for a reader above the end that resize started B214's
// settle, which kept putting his old row back for 700 ms while B244's jump was taking him to the end.
// Gate 467-send-tall-from-above: 690 px above the end, the sent message out of view.
import { describe, it, expect, afterEach, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { transcriptScroll, __scrollParts } from "@/components/claude/messages/transcript-scroll";

let observed: (() => void) | null = null;
class FakeResizeObserver {
  constructor(cb: () => void) {
    observed = cb;
  }
  observe() {}
  disconnect() {}
}

/** 40 rows of 100 px, read from 950 of 4000. */
function scroller() {
  const el = document.createElement("div");
  const st = { top: 950, h: 776 };
  Object.defineProperty(el, "scrollTop", { get: () => st.top, set: (v: number) => void (st.top = v), configurable: true });
  Object.defineProperty(el, "scrollHeight", { get: () => 4000, configurable: true });
  Object.defineProperty(el, "clientHeight", { get: () => st.h, configurable: true });
  Object.defineProperty(el, "clientWidth", { get: () => 900, configurable: true });
  el.getBoundingClientRect = () => ({ top: 0, bottom: st.h }) as DOMRect;
  el.scrollTo = ((o: ScrollToOptions) => void (st.top = Math.min(o.top ?? 0, 4000 - st.h))) as typeof el.scrollTo;
  for (let i = 0; i < 40; i++) {
    const row = document.createElement("div");
    row.setAttribute("data-index", String(i));
    row.getBoundingClientRect = () => ({ top: i * 100 - st.top, bottom: (i + 1) * 100 - st.top }) as DOMRect;
    el.appendChild(row);
  }
  // the pane around it: what the view loses, its composer took (B843 reads the composer's own height)
  const pane = document.createElement("div");
  pane.className = "lc-pane";
  const composer = document.createElement("div");
  composer.className = "lc-pane-input";
  Object.defineProperty(composer, "offsetHeight", { get: () => 820 - st.h, configurable: true });
  pane.append(el, composer);
  document.body.appendChild(pane);
  return { el, st };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("B467: a jump to the end during the composer's settle", () => {
  it("THE REPORT: a settle begun for a reader stops pulling him back once he follows the end", () => {
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const { el, st } = scroller();
    const follow = { current: false };
    renderHook(() => __scrollParts.useLayoutAnchor(el, { current: null }, follow));
    st.h += 80; // the composer shrinks as the message leaves it
    observed?.();
    vi.advanceTimersByTime(20);
    follow.current = true; // the jump
    el.scrollTo({ top: 4000 });
    vi.advanceTimersByTime(1000);
    expect(st.top).toBe(4000 - st.h);
  });

  it("a reader who stays a reader keeps his row (B214)", () => {
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const { el, st } = scroller();
    renderHook(() => __scrollParts.useLayoutAnchor(el, { current: null }, { current: false }));
    st.h += 80;
    observed?.();
    vi.advanceTimersByTime(1000);
    expect(st.top).toBe(870);
  });

  it("a jump to the end starts following at once, before any scroll is read", () => {
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const { el } = scroller();
    const atBottomRef = { current: false };
    // 2026-11-25 (the scroll's one owner): the End button calls the owner's jumpToEnd; no key prop
    renderHook(() => __scrollParts.useEndControl({ scrollParent: el, atBottomRef, messageCount: 0, unitCount: 3 }));
    expect(atBottomRef.current).toBe(false);
    transcriptScroll(el).jumpToEnd();
    expect(atBottomRef.current).toBe(true);
  });
});
