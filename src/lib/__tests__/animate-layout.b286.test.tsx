// @vitest-environment jsdom
//
// B286 (owner 2026-10-22: "a click to pin takes a moment before it docks to the left; once something
// white appeared and the panes shrank"): pinning the sidebar from its hover overlay unmounted the
// overlay's sidebar and mounted the column's, a NEW element, so the chrome FLIP played the drawer's
// enter (opacity 0, 16 px off) where the overlay had just been: a frame with neither drawn, the base
// showing through (white in the light theme) next to the panes that had just jumped right.
//
// FAILS BEFORE: the column got the enter animation (opacity 0 -> 1) in both of the first two cases.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { useChromeFlip } from "../animate-layout";
import { applyMotionPref } from "../motion";

type Anim = { el: Element; keyframes: Keyframe[]; opts: KeyframeAnimationOptions };
let anims: Anim[] = [];
let overlayLeft = 0;
const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

beforeEach(() => {
  anims = [];
  overlayLeft = 0;
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  applyMotionPref("subtle", false);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    // the overlay's sidebar may still be mid-slide (its own CSS enter); the column sits at 0
    if (this.closest("[data-testid='sidebar-overlay']")) return rect(overlayLeft, 0, 260, 800);
    return rect(0, 0, 260, 800);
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

/** App's shape: hidden + overlay open, then pinned (the overlay goes, the column comes, one commit). */
function Shell({ pinned, peek }: { pinned: boolean; peek: boolean }) {
  useChromeFlip(String(pinned));
  return (
    <div>
      {pinned && <aside className="lc-sidebar" data-flip="sidebar" data-testid="column" />}
      {peek && !pinned && (
        <div data-testid="sidebar-overlay">
          <aside className="lc-sidebar" data-flip="sidebar" />
        </div>
      )}
      <div className="lc-grid"><div className="lc-pane" /></div>
    </div>
  );
}

describe("B286 - pinning from the hover overlay docks in place", () => {
  it("the column takes the overlay's box: nothing plays", () => {
    const { container, rerender } = render(<Shell pinned={false} peek={true} />);
    rerender(<Shell pinned={true} peek={false} />);
    expect(container.querySelector("[data-testid='column']")).not.toBeNull();
    expect(anims).toHaveLength(0);
  });

  it("pinned mid-slide: the column moves on from where the overlay was - transform only, never faded out", () => {
    overlayLeft = 10;
    const { container, rerender } = render(<Shell pinned={false} peek={true} />);
    rerender(<Shell pinned={true} peek={false} />);
    const col = container.querySelector("[data-testid='column']");
    const own = anims.filter((a) => a.el === col);
    expect(own).toHaveLength(1);
    expect(String(own[0].keyframes[0].transform)).toContain("translate(10px, 0px)");
    expect(own[0].keyframes.some((k) => k.opacity !== undefined)).toBe(false);
  });

  it("pinning with no overlay open still slides the column in (the drawer's enter, T1878)", () => {
    const { container, rerender } = render(<Shell pinned={false} peek={false} />);
    rerender(<Shell pinned={true} peek={false} />);
    const slide = anims.find((a) => a.el === container.querySelector("[data-testid='column']"));
    expect(slide?.keyframes[0].opacity).toBe(0);
  });
});
