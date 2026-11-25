// @vitest-environment jsdom
//
// T1878 (s851): toggling the app sidebar (or the right pane in column mode) made every pane blink -
// the pane FLIP scaled it by ~20 % and held its content at opacity 0 for 45 % of the move. The chrome
// binding now plays only the drawers themselves ([data-flip]); panes jump to the new width.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { useChromeFlip, useLayoutFlip } from "../animate-layout";
import { MOTION_MOVE_MS, applyMotionPref } from "../motion";

type Anim = { el: Element; keyframes: Keyframe[]; opts: KeyframeAnimationOptions };
let anims: Anim[] = [];
const boxes = new Map<Element, DOMRect>();
const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

beforeEach(() => {
  anims = [];
  boxes.clear();
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  applyMotionPref("subtle", false);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    // The pane's box follows the DOM: with the sidebar mounted it starts at 288 px (a 20 %+ resize).
    if (this.classList.contains("lc-pane")) return document.querySelector(".lc-sidebar") ? rect(288, 0, 1112, 800) : rect(0, 0, 1400, 800);
    return boxes.get(this) ?? rect(0, 0, 288, 800);
  });
  (HTMLElement.prototype as unknown as { animate: unknown }).animate = function (this: Element, keyframes: Keyframe[], opts: KeyframeAnimationOptions) {
    const a = { el: this, keyframes, opts, cancel: vi.fn() };
    anims.push(a);
    return a as unknown as Animation;
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Shell({ open }: { open: boolean }) {
  useChromeFlip(String(open));
  return (
    <div>
      {open && <aside className="lc-sidebar" data-flip="sidebar" />}
      <div className="lc-grid">
        <div className="lc-pane"><div className="head" /><div className="body" /></div>
      </div>
    </div>
  );
}

describe("sidebar toggle (T1878)", () => {
  it("starts no animation on a pane or its children; only the sidebar slides in", () => {
    const { container, rerender } = render(<Shell open={false} />);
    const pane = container.querySelector(".lc-pane")!;
    rerender(<Shell open={true} />);
    const sidebar = container.querySelector(".lc-sidebar")!;
    expect(anims.filter((a) => a.el === pane || a.el.parentElement === pane)).toHaveLength(0);
    expect(anims.some((a) => a.el === sidebar)).toBe(true);
  });

  it("the sidebar slides from the left, 180 ms, transform + opacity", () => {
    const { container, rerender } = render(<Shell open={false} />);
    rerender(<Shell open={true} />);
    const slide = anims.find((a) => a.el === container.querySelector(".lc-sidebar"))!;
    expect(String(slide.keyframes[0].transform)).toMatch(/^translateX\(-\d+px\)$/);
    expect(slide.opts.duration).toBe(MOTION_MOVE_MS);
  });

  it("maximize / restore (the grid's own FLIP) still moves the pane and holds its content", () => {
    function Grid({ solo }: { solo: boolean }) {
      useLayoutFlip(String(solo));
      return (
        <div className="lc-grid">
          <div className="lc-pane" data-solo={solo ? "1" : "0"}><div className="head" /></div>
        </div>
      );
    }
    const { container, rerender } = render(<Grid solo={false} />);
    const pane = container.querySelector(".lc-pane")!;
    // First is captured during the render that changes the signature (quarter cell), Last after
    // commit (the whole grid): a scale far above the hold threshold.
    let calls = 0;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (!this.classList.contains("lc-pane")) return rect(0, 0, 10, 10);
      calls += 1;
      return calls === 1 ? rect(700, 0, 700, 400) : rect(0, 0, 1400, 800);
    });
    rerender(<Grid solo={true} />);
    expect(anims.some((a) => a.el === pane)).toBe(true);
    expect(anims.some((a) => a.el.parentElement === pane && a.keyframes.some((k) => k.opacity === 0))).toBe(true);
  });

  it("closing the sidebar animates nothing (exits are instant, panes jump)", () => {
    const { rerender } = render(<Shell open={true} />);
    rerender(<Shell open={false} />);
    expect(anims).toHaveLength(0);
  });
});
