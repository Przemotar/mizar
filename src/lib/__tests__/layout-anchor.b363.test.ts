// @vitest-environment jsdom
//
// B363 (report 2026-10-23-1301: "as I type in the input box the session window moves and hides my
// ending"): typing grows the composer a line at a time, each growth inside the previous one's settle
// window. Each resize applied only its own line to the anchor read before the first one, so the
// earlier lines' worth slid under the composer (gate 363-b363: 112 px after 8 lines).
import { describe, it, expect, afterEach, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { __scrollParts } from "@/components/claude/messages/transcript-scroll";

let observed: (() => void) | null = null;
class FakeResizeObserver {
  constructor(cb: () => void) {
    observed = cb;
  }
  observe() {}
  disconnect() {}
}

/** A scroller of 40 rows of 100 px, scrolled to 950, whose height the test changes. */
function scroller() {
  const el = document.createElement("div");
  const st = { top: 950, h: 776 };
  Object.defineProperty(el, "scrollTop", { get: () => st.top, set: (v: number) => void (st.top = v), configurable: true });
  Object.defineProperty(el, "scrollHeight", { get: () => 4000, configurable: true });
  Object.defineProperty(el, "clientHeight", { get: () => st.h, configurable: true });
  Object.defineProperty(el, "clientWidth", { get: () => 900, configurable: true });
  el.getBoundingClientRect = () => ({ top: 0, bottom: st.h }) as DOMRect;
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

describe("B363: the composer growing a line at a time", () => {
  it("THE REPORT: three lines 100 ms apart move the view up by all three, not only the last", () => {
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const { el, st } = scroller();
    renderHook(() => __scrollParts.useLayoutAnchor(el, { current: null }));
    for (let line = 0; line < 3; line++) {
      st.h -= 20;
      observed?.();
      vi.advanceTimersByTime(100);
    }
    vi.advanceTimersByTime(1000);
    // the bottom of what he read stays put: the view moved up by the 60 px the composer took
    expect(st.top).toBe(1010);
  });
  it("one growth alone is unchanged (B214)", () => {
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const { el, st } = scroller();
    renderHook(() => __scrollParts.useLayoutAnchor(el, { current: null }));
    st.h -= 171;
    observed?.();
    vi.advanceTimersByTime(1000);
    expect(st.top).toBe(1121);
  });
});
