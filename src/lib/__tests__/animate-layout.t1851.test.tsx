// @vitest-environment jsdom
//
// T1851 card B (s850): the grid FLIP engine. What these pin: the invert math, Off / reduced motion =
// zero animations, a mid-flight interrupt measures BEFORE it cancels (so the next move starts where
// the eye is), exits are instant, and a maximize never remounts a pane (the T254 invariant: a
// remount disposes the pane's live terminal).

import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import {
  APPEAR_DELAY_MS,
  CONTENT_HOLD,
  DRAWER_SHIFT_PX,
  captureLayout,
  flipDelta,
  needsContentHold,
  playLayout,
} from "../animate-layout";
import { MOTION_FAST_MS, MOTION_MOVE_MS, applyMotionPref } from "../motion";

const mounts = vi.fn();
vi.mock("@/components/pane/PaneShell", () => ({
  PaneShell: ({ tab, isSolo }: { tab: { tabId: string }; isSolo: boolean }) => {
    useEffect(() => {
      mounts(tab.tabId);
    }, [tab.tabId]);
    return (
      <div className="lc-pane" data-pane-tab={tab.tabId} data-solo={isSolo ? "1" : undefined}>
        <div className="head">{tab.tabId}</div>
        <div className="body" />
      </div>
    );
  },
}));

import { GridLayout } from "@/components/pane/GridLayout";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

type Anim = { cancel: ReturnType<typeof vi.fn>; el: Element; keyframes: Keyframe[]; opts: KeyframeAnimationOptions };
let anims: Anim[] = [];
let log: string[] = [];
const boxes = new Map<Element, DOMRect | null>();

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

function setReducedMotion(on: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: on && q.includes("prefers-reduced-motion"),
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  anims = [];
  log = [];
  boxes.clear();
  mounts.mockClear();
  setReducedMotion(false);
  applyMotionPref("subtle", false);
  // jsdom has no layout and no Web Animations: both are stubbed per element.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    log.push(`measure:${this.className}`);
    return boxes.get(this) ?? rect(-100000, 0, 900, 700);
  });
  (HTMLElement.prototype as unknown as { animate: unknown }).animate = function (
    this: Element,
    keyframes: Keyframe[],
    opts: KeyframeAnimationOptions,
  ) {
    const a: Anim = {
      el: this,
      keyframes,
      opts,
      cancel: vi.fn(() => log.push(`cancel:${(this as HTMLElement).className}`)),
    };
    anims.push(a);
    return a as unknown as Animation;
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function grid(n: number) {
  const g = document.createElement("div");
  g.className = "lc-grid";
  const panes = Array.from({ length: n }, (_, i) => {
    const p = document.createElement("div");
    p.className = `lc-pane p${i}`;
    p.innerHTML = `<div class="head"></div><div class="body"></div>`;
    g.appendChild(p);
    return p;
  });
  document.body.appendChild(g);
  return { g, panes };
}

describe("flipDelta: the invert", () => {
  it("quarter tile to full window: translate to the old corner, scale by old / new", () => {
    expect(flipDelta(rect(400, 300, 400, 300), rect(0, 0, 800, 600))).toEqual({ dx: 400, dy: 300, sx: 0.5, sy: 0.5 });
  });
  it("a box that did not move (sub-pixel) is left alone", () => {
    expect(flipDelta(rect(10, 10, 400, 300), rect(10.4, 10.2, 401, 300))).toBeNull();
  });
  it("a 2x scale holds the content; a 5 % reflow does not", () => {
    expect(needsContentHold({ dx: 0, dy: 0, sx: 0.5, sy: 0.5 })).toBe(true);
    expect(needsContentHold({ dx: 20, dy: 0, sx: 0.95, sy: 1 })).toBe(false);
  });
});

describe("captureLayout + playLayout", () => {
  it("maximize: the solo pane FLIPs 180 ms from its tile, its content is held for the first 45 %, parked siblings do nothing", () => {
    const { panes } = grid(4);
    panes.forEach((p, i) => boxes.set(p, rect((i % 2) * 400, Math.floor(i / 2) * 300, 400, 300)));
    captureLayout();
    boxes.set(panes[3], rect(0, 0, 800, 600));
    [0, 1, 2].forEach((i) => boxes.set(panes[i], null)); // parked off-screen
    playLayout();
    const move = anims.find((a) => a.el === panes[3] && String(a.keyframes[0].transform).includes("scale"));
    expect(move?.keyframes[0].transform).toBe("translate(400px, 300px) scale(0.5, 0.5)");
    expect(move?.opts.duration).toBe(MOTION_MOVE_MS);
    const holds = anims.filter((a) => a.el.parentElement === panes[3]);
    expect(holds).toHaveLength(2);
    expect(holds[0].keyframes[1]).toEqual({ opacity: 0, offset: CONTENT_HOLD });
    expect(anims.filter((a) => [0, 1, 2].some((i) => a.el === panes[i]))).toHaveLength(0);
  });

  it("restore: siblings back from off-screen fade in 120 ms after 55 ms", () => {
    const { panes } = grid(2);
    boxes.set(panes[0], null);
    boxes.set(panes[1], rect(0, 0, 800, 600));
    captureLayout();
    boxes.set(panes[0], rect(0, 0, 400, 600));
    boxes.set(panes[1], rect(400, 0, 400, 600));
    playLayout();
    const fade = anims.find((a) => a.el === panes[0])!;
    expect(fade.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect(fade.opts).toMatchObject({ duration: MOTION_FAST_MS, delay: APPEAR_DELAY_MS });
  });

  it("close: the closed pane just goes, the survivor moves", () => {
    const { g, panes } = grid(2);
    boxes.set(panes[0], rect(0, 0, 400, 600));
    boxes.set(panes[1], rect(400, 0, 400, 600));
    captureLayout();
    g.removeChild(panes[0]);
    boxes.set(panes[1], rect(0, 0, 800, 600));
    playLayout();
    expect(anims.map((a) => a.el)).not.toContain(panes[0]);
    expect(anims.find((a) => a.el === panes[1])?.keyframes[0].transform).toBe("translate(400px, 0px) scale(0.5, 1)");
  });

  it("the right pane slides in 16 px from its edge", () => {
    grid(0);
    const right = document.createElement("div");
    right.setAttribute("data-flip", "right-pane");
    captureLayout();
    document.body.appendChild(right);
    boxes.set(right, rect(500, 0, 300, 600));
    playLayout();
    expect(anims[0].keyframes[0]).toEqual({ opacity: 0, transform: `translateX(${DRAWER_SHIFT_PX}px)` });
    expect(anims[0].opts.duration).toBe(MOTION_MOVE_MS);
  });

  it("an interrupt measures BEFORE it cancels, so the next move starts where the eye is", () => {
    const { panes } = grid(1);
    boxes.set(panes[0], rect(0, 0, 400, 300));
    captureLayout();
    boxes.set(panes[0], rect(0, 0, 800, 600));
    playLayout();
    expect(anims.length).toBeGreaterThan(0);
    log = [];
    captureLayout();
    const measured = log.indexOf("measure:lc-pane p0");
    const cancelled = log.findIndex((l) => l.startsWith("cancel:"));
    expect(measured).toBeGreaterThanOrEqual(0);
    expect(cancelled).toBeGreaterThan(measured);
  });

  it("Motion Off: nothing is measured and nothing plays", () => {
    const { panes } = grid(1);
    applyMotionPref("off", false);
    boxes.set(panes[0], rect(0, 0, 400, 300));
    captureLayout();
    boxes.set(panes[0], rect(0, 0, 800, 600));
    expect(playLayout()).toEqual([]);
    expect(anims).toHaveLength(0);
    expect(log).toHaveLength(0);
  });

  it("OS reduced motion: nothing plays either", () => {
    const { panes } = grid(1);
    setReducedMotion(true);
    boxes.set(panes[0], rect(0, 0, 400, 300));
    captureLayout();
    boxes.set(panes[0], rect(0, 0, 800, 600));
    expect(playLayout()).toEqual([]);
    expect(anims).toHaveLength(0);
  });
});

describe("GridLayout: maximize animates without remounting a pane (T254)", () => {
  const tabs = (n: number): Tab[] =>
    Array.from({ length: n }, (_, i) => ({
      tabId: `t${i}`,
      agentId: "alpha",
      label: "alpha",
      session: null,
      status: "ready" as const,
      overrides: {},
    }));

  it("toggling solo on and off keeps every pane's DOM node and never mounts it twice", () => {
    // The rect follows the pane's solo flag: a quarter tile, the full window, or parked.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (!this.classList.contains("lc-pane")) return rect(0, 0, 0, 0);
      const soloOn = this.parentElement?.classList.contains("lc-grid-solo");
      const i = Number(this.getAttribute("data-pane-tab")?.slice(1));
      if (!soloOn) return rect((i % 2) * 400, Math.floor(i / 2) * 300, 400, 300);
      return this.hasAttribute("data-solo") ? rect(0, 0, 800, 600) : rect(-100000, 0, 900, 700);
    });
    const list = tabs(4);
    useTabsStore.setState({ activeTabId: "t3", soloTabId: null });
    const { container, rerender } = render(<GridLayout tabs={list} agents={[]} cliOptions={null} />);
    const before = Array.from(container.querySelectorAll(".lc-pane"));
    expect(mounts).toHaveBeenCalledTimes(4);

    act(() => useTabsStore.setState({ soloTabId: "t3" }));
    rerender(<GridLayout tabs={list} agents={[]} cliOptions={null} />);
    expect(container.querySelector(".lc-grid-solo")).toBeTruthy();
    expect(anims.some((a) => a.el === before[3] && String(a.keyframes[0].transform).startsWith("translate(400px, 300px)"))).toBe(true);

    act(() => useTabsStore.setState({ soloTabId: null }));
    rerender(<GridLayout tabs={list} agents={[]} cliOptions={null} />);
    expect(Array.from(container.querySelectorAll(".lc-pane"))).toEqual(before);
    expect(mounts).toHaveBeenCalledTimes(4);
  });
});
