// @vitest-environment jsdom
//
// B224 (owner 2026-10-18, pick C): a pane dragged by its grip becomes a card at 42 %; over the gap
// between two panes a ghost card stands in the gap and the drop inserts there; over a pane's middle
// that pane says "Swap"; Esc, a drop on nothing or the pointer out of the window put it back.
// The gesture is the production one (`use-pane-drag.ts`) on a stand-in pane; jsdom lays nothing
// out, so each tile gets the box a 3 x 2 grid would give it.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, act } from "@testing-library/react";

const paneRenders = vi.hoisted(() => ({ n: 0 }));
vi.mock("../pane/PaneShell", () => ({
  PaneShell: ({ tab, slot }: { tab: { tabId: string }; slot?: number }) => {
    paneRenders.n++;
    const drag = usePaneDrag(tab.tabId);
    return (
      <div className="lc-pane" data-testid="pane" {...{ [GRID_TAB_ATTR]: tab.tabId }} style={slot ? { order: slot } : undefined}>
        <span className="drag-grip" data-testid={`grip-${tab.tabId}`} {...drag.gripProps} />
      </div>
    );
  },
}));

// The FLIP's First must be read while the card is still drawn (the pane grows back from the card).
const firstSeen: string[] = [];
vi.mock("@/lib/animate-layout", async (orig) => {
  const real = await orig<typeof import("@/lib/animate-layout")>();
  return {
    ...real,
    captureLayout: (...args: Parameters<typeof real.captureLayout>) => {
      firstSeen.push((document.querySelector('[data-grid-tab="p6"]') as HTMLElement | null)?.style.transform ?? "");
      return real.captureLayout(...args);
    },
  };
});

import { GridLayout } from "../pane/GridLayout";
import { GRID_TAB_ATTR, usePaneDrag, CARD_SCALE, cancelPaneDrag } from "@/lib/use-pane-drag";
import { useTabsStore } from "@/stores/tabsStore";
import { usePaneDragStore } from "@/stores/paneDragStore";
import { usePaneSizesStore } from "@/stores/paneSizesStore";
import type { Tab } from "@/stores/tabsStore";

// 3 x 2 inside jsdom's 1024 x 768 window: panes 330 x 340, 6 px gaps, the grid at (6, 6)
const PW = 330, PH = 340, G = 6;
const ids = ["p1", "p2", "p3", "p4", "p5", "p6"];
const tab = (id: string): Tab => ({ tabId: id, agentId: "alpha", label: id, session: null, status: "ready", overrides: {} });
const order = () => useTabsStore.getState().tabs.map((t) => t.tabId);
const frame = () => act(() => new Promise<void>((ok) => requestAnimationFrame(() => ok())));

function box(left: number, top: number, width: number, height: number) {
  return () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) });
}

function mount() {
  useTabsStore.setState({ tabs: ids.map(tab) });
  const view = render(<GridLayout tabs={useTabsStore.getState().tabs} agents={[]} cliOptions={null} />);
  const grid = view.container.querySelector(".lc-grid") as HTMLElement;
  grid.getBoundingClientRect = box(0, 0, 3 * PW + 4 * G, 2 * PH + 3 * G);
  ids.forEach((id, i) => {
    const el = view.container.querySelector(`[${GRID_TAB_ATTR}="${id}"]`) as HTMLElement;
    el.getBoundingClientRect = box(G + (i % 3) * (PW + G), G + Math.floor(i / 3) * (PH + G), PW, PH);
  });
  const el = (id: string) => view.container.querySelector(`[${GRID_TAB_ATTR}="${id}"]`) as HTMLElement;
  return { ...view, el, grip: (id: string) => view.getByTestId(`grip-${id}`) };
}

const gap12 = G + PW + G / 2; // x of the gap line between places 1 and 2
const down = (el: HTMLElement, x: number, y: number) => fireEvent.pointerDown(el, { pointerId: 1, button: 0, buttons: 1, clientX: x, clientY: y });
const move = (x: number, y: number) => fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientX: x, clientY: y });
const up = (x: number, y: number) => fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y });

beforeEach(() => {
  usePaneSizesStore.setState({ byCount: {} });
  useTabsStore.setState({ tabs: [], activeTabId: null, soloTabId: null });
  usePaneDragStore.setState({ draggingTabId: null, target: null });
});
afterEach(() => {
  cancelPaneDrag(); // a test that ends mid-drag must not leave it to the next
  cleanup();
});

describe("B224: a pane into a place in the order", () => {
  it("a press and a move of 4 px or less is not a drag", () => {
    const v = mount();
    down(v.grip("p6"), 700, 360);
    move(703, 362);
    up(703, 362);
    expect(v.el("p6").style.transform).toBe("");
    expect(usePaneDragStore.getState().draggingTabId).toBeNull();
    expect(order()).toEqual(ids);
  });

  it("dragged, the pane is a card at 42 % below-right of the pointer; over a gap the ghost stands in it", async () => {
    const v = mount();
    down(v.grip("p6"), 700, 360);
    move(gap12, 150);
    await frame();
    const card = v.el("p6");
    // home (678, 352); the card's corner at pointer + (14, 16)
    expect(card.style.transform).toBe(`translate(${gap12 + 14 - 678}px, ${150 + 16 - 352}px) scale(${CARD_SCALE})`);
    expect(card.style.transformOrigin).toBe("0 0");
    expect(card.hasAttribute("data-pane-dragging")).toBe(true);
    expect(usePaneDragStore.getState().target).toMatchObject({ kind: "insert", index: 1 });
    const ghost = v.getByTestId("drop-ghost");
    // 18 px wide, centred on the gap line (the grid at 0, 0), 62 % of the row's height, centred on it
    expect(ghost.style.width).toBe("18px");
    expect(parseFloat(ghost.style.left) + 9).toBeCloseTo(gap12, 5);
    expect(parseFloat(ghost.style.height)).toBeCloseTo(PH * 0.62, 5);
    expect(parseFloat(ghost.style.top)).toBeCloseTo(G + (PH - PH * 0.62) / 2, 5);
    // nothing else moved, nothing reordered before the drop
    for (const id of ids.slice(0, 5)) expect(v.el(id).style.transform).toBe("");
    expect(order()).toEqual(ids);
    expect(v.queryByTestId("drop-swap")).toBeNull();
  });

  it("the drop in the gap between places 1 and 2 gives 1, 6, 2, 3, 4, 5 and clears the card", async () => {
    const v = mount();
    down(v.grip("p6"), 700, 360);
    move(gap12, 150);
    await frame();
    firstSeen.length = 0;
    up(gap12, 150);
    expect(firstSeen).toHaveLength(1);
    expect(firstSeen[0]).toContain(`scale(${CARD_SCALE})`);
    expect(order()).toEqual(["p1", "p6", "p2", "p3", "p4", "p5"]);
    expect(v.el("p6").style.transform).toBe("");
    expect(v.el("p6").hasAttribute("data-pane-dragging")).toBe(false);
    expect(usePaneDragStore.getState().draggingTabId).toBeNull();
    expect(usePaneDragStore.getState().target).toBeNull();
  });

  it("over a pane's middle that pane says Swap; the drop trades the two", async () => {
    const v = mount();
    down(v.grip("p6"), 700, 360);
    move(510, 500); // the middle of place 5
    await frame();
    const swap = v.getByTestId("drop-swap");
    expect(swap.getAttribute("data-target")).toBe("p5");
    expect(swap.textContent).toBe("⇄ Swap");
    expect(swap.style.left).toBe(`${G + PW + G}px`);
    expect(v.queryByTestId("drop-ghost")).toBeNull();
    up(510, 500);
    expect(order()).toEqual(["p1", "p2", "p3", "p4", "p6", "p5"]);
  });

  it("Esc puts the card back and keeps the order; the pane under it never sees the key", async () => {
    const v = mount();
    const paneKeys = vi.fn();
    document.addEventListener("keydown", paneKeys);
    down(v.grip("p6"), 700, 360);
    move(gap12, 150);
    await frame();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(paneKeys).not.toHaveBeenCalled();
    document.removeEventListener("keydown", paneKeys);
    expect(v.el("p6").style.transform).toBe("");
    expect(usePaneDragStore.getState().draggingTabId).toBeNull();
    up(gap12, 150); // the release after a cancel does nothing
    expect(order()).toEqual(ids);
  });

  it("a pane alone in the grid (solo) does not become a card: there is nowhere to go", () => {
    const v = mount();
    act(() => useTabsStore.setState({ soloTabId: "p6" }));
    v.rerender(<GridLayout tabs={useTabsStore.getState().tabs} agents={[]} cliOptions={null} />);
    down(v.grip("p6"), 700, 360);
    move(gap12, 150);
    expect(v.el("p6").style.transform).toBe("");
    expect(usePaneDragStore.getState().draggingTabId).toBeNull();
  });

  it("a drop on its own place, or the pointer leaving the window, changes nothing", async () => {
    const v = mount();
    down(v.grip("p6"), 700, 360);
    move(840, 500); // inside its own (empty) place
    await frame();
    expect(usePaneDragStore.getState().target).toBeNull();
    up(840, 500);
    expect(order()).toEqual(ids);
    expect(v.el("p6").style.transform).toBe("");

    down(v.grip("p1"), 20, 20);
    move(gap12 + 340, 150);
    move(-5, 150);
    expect(v.el("p1").style.transform).toBe("");
    up(gap12 + 340, 150);
    expect(order()).toEqual(ids);
  });

  it("pointer moves across targets re-render no pane and write nothing to the tabs store", async () => {
    const v = mount();
    let tabWrites = 0;
    const unsub = useTabsStore.subscribe(() => tabWrites++);
    down(v.grip("p6"), 700, 360);
    move(gap12, 150);
    await frame();
    const before = paneRenders.n;
    for (const [x, y] of [[510, 500], [gap12 + PW + G, 150], [170, 500], [gap12, 150]] as const) {
      move(x, y);
      await frame();
    }
    expect(v.getByTestId("drop-ghost")).toBeTruthy(); // the targets did change on the way
    expect(paneRenders.n).toBe(before);
    expect(tabWrites).toBe(0);
    unsub();
  });

  it("one visible pane (the others minimized) does not become a card", () => {
    useTabsStore.setState({ tabs: [tab("p1"), { ...tab("p2"), minimized: true }] });
    const v = render(<GridLayout tabs={useTabsStore.getState().tabs} agents={[]} cliOptions={null} />);
    const grip = v.getByTestId("grip-p1");
    down(grip, 20, 20);
    move(200, 200);
    expect((v.container.querySelector('[data-grid-tab="p1"]') as HTMLElement).style.transform).toBe("");
    expect(usePaneDragStore.getState().draggingTabId).toBeNull();
  });

  it("a change of the visible panes or a window resize mid-drag puts the card back", async () => {
    const v = mount();
    down(v.grip("p6"), 700, 360);
    move(gap12, 150);
    await frame();
    // a status change of a tab is not a change of the grid: the drag goes on
    act(() => useTabsStore.setState({ tabs: useTabsStore.getState().tabs.map((t) => (t.tabId === "p2" ? { ...t, status: "ended" as const } : t)) }));
    expect(v.el("p6").style.transform).toContain("scale");
    act(() => useTabsStore.setState({ tabs: [...useTabsStore.getState().tabs, tab("p7")] }));
    expect(v.el("p6").style.transform).toBe("");
    expect(usePaneDragStore.getState().draggingTabId).toBeNull();

    down(v.grip("p1"), 20, 20);
    move(gap12, 150);
    fireEvent(window, new Event("resize"));
    expect(v.el("p1").style.transform).toBe("");
    up(gap12, 150);
    expect(order()).toEqual([...ids, "p7"]);
  });

  describe("with the animations stubbed", () => {
    type Stub = { keyframes: Keyframe[]; onfinish: (() => void) | null; oncancel: (() => void) | null; cancel: () => void };
    let made: Stub[] = [];
    const proto = HTMLElement.prototype as unknown as { animate?: unknown; getAnimations?: unknown };
    beforeEach(() => {
      made = [];
      proto.animate = vi.fn(function (keyframes: Keyframe[]) {
        const a: Stub = {
          keyframes,
          onfinish: null,
          oncancel: null,
          // as in a browser, the cancel event comes later, not inside cancel()
          cancel: () => queueMicrotask(() => a.oncancel?.()),
        };
        made.push(a);
        return a;
      });
      proto.getAnimations = function () {
        return made;
      };
    });
    afterEach(() => {
      delete proto.animate;
      delete proto.getAnimations;
      document.documentElement.removeAttribute("data-motion");
    });

    it("a re-grab during the 180 ms return keeps the new card's mark (the old return's cancel is late)", async () => {
      const v = mount();
      down(v.grip("p6"), 700, 360);
      move(gap12, 150);
      await frame();
      fireEvent.keyDown(document.body, { key: "Escape" });
      const back = made.at(-1)!;
      expect(back.keyframes.at(-1)).toMatchObject({ transform: "none" }); // the return runs
      down(v.grip("p6"), 700, 360);
      move(gap12, 150); // the new card cancels the return
      await act(async () => {
        await Promise.resolve();
      });
      expect(v.el("p6").hasAttribute("data-pane-dragging")).toBe(true);
      back.onfinish?.(); // a late finish does not strip it either
      expect(v.el("p6").hasAttribute("data-pane-dragging")).toBe(true);
    });

    it("the lift is one keyframe, its end the live inline transform", async () => {
      const v = mount();
      down(v.grip("p6"), 700, 360);
      move(gap12, 150);
      expect(made[0]!.keyframes).toHaveLength(1);
      expect(v.el("p6").style.transform).toContain(`scale(${CARD_SCALE})`);
    });

    it("Motion Off (SPEC 8): the card still shrinks; no lift, no return, an instant drop", async () => {
      document.documentElement.setAttribute("data-motion", "off");
      const v = mount();
      down(v.grip("p6"), 700, 360);
      move(gap12, 150);
      await frame();
      expect(v.el("p6").style.transform).toContain(`scale(${CARD_SCALE})`);
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(v.el("p6").style.transform).toBe("");
      expect(v.el("p6").hasAttribute("data-pane-dragging")).toBe(false);
      down(v.grip("p6"), 700, 360);
      move(gap12, 150);
      await frame();
      up(gap12, 150);
      expect(order()).toEqual(["p1", "p6", "p2", "p3", "p4", "p5"]);
      expect(v.el("p6").hasAttribute("data-pane-landing")).toBe(false);
      expect(made).toHaveLength(0);
    });

    it("the dropped pane stays above the others until its FLIP has landed", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      try {
        const v = mount();
        down(v.grip("p6"), 700, 360);
        move(gap12, 150);
        await frame();
        up(gap12, 150);
        expect(v.el("p6").hasAttribute("data-pane-landing")).toBe(true);
        vi.advanceTimersByTime(300);
        expect(v.el("p6").hasAttribute("data-pane-landing")).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
