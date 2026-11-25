// @vitest-environment jsdom
//
// B259 (owner pick 2026-10-21, "opcja B"): the working bands run as one wave - a pane 0.35 s later
// per grid column to its left and 0.2 s later per row above it, a sidebar row 0.2 s later per row.

import { describe, it, expect } from "vitest";
import { paneOffsets, syncSweeps, SWEEP_NAME } from "../sweep-sync";

describe("B259 the wave's offsets come from where the panes are", () => {
  it("2 x 2: left before right, top before bottom", () => {
    expect(paneOffsets([{ x: 266, y: 6 }, { x: 1157, y: 6 }, { x: 266, y: 559 }, { x: 1157, y: 559 }])).toEqual([0, 350, 200, 550]);
  });

  it("3 x 2 and a split row (one wide pane on top) count columns by position", () => {
    expect(paneOffsets([{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 1200, y: 0 }, { x: 0, y: 500 }, { x: 600, y: 500 }, { x: 1200, y: 500 }])).toEqual([0, 350, 700, 200, 550, 900]);
    expect(paneOffsets([{ x: 0, y: 0 }, { x: 0, y: 500 }, { x: 900, y: 500 }])).toEqual([0, 200, 550]);
  });

  it("one pane, and sub-pixel drift, are column 0 row 0", () => {
    expect(paneOffsets([{ x: 266, y: 6 }])).toEqual([0]);
    expect(paneOffsets([{ x: 266.4, y: 6 }, { x: 267, y: 559.2 }])).toEqual([0, 200]);
  });
});

describe("B259 syncSweeps puts each running band on the wave", () => {
  function fakeDoc() {
    document.body.innerHTML = `
      <aside class="lc-sidebar"><div class="lc-sb-session" id="r0"></div><div class="lc-sb-session" id="r1"></div></aside>
      <div class="lc-grid">
        <div class="lc-pane" id="p0"><span class="lc-pane-sweep"></span></div>
        <div class="lc-pane" id="p1"><span class="lc-pane-sweep"></span></div>
        <div class="lc-pane" id="p2" data-minimized><span class="lc-pane-sweep"></span></div>
      </div>`;
    const at = { p0: [266, 6], p1: [1157, 6], p2: [-5000, 6] } as Record<string, [number, number]>;
    for (const [id, [x, y]] of Object.entries(at))
      document.getElementById(id)!.getBoundingClientRect = () => ({ left: x, top: y }) as DOMRect;
    const sweep = (id: string) => document.querySelector(`#${id} .lc-pane-sweep`)!;
    const anims = [
      { animationName: SWEEP_NAME, startTime: 12345, effect: { target: sweep("p0") } },
      { animationName: SWEEP_NAME, startTime: 999, effect: { target: sweep("p1") } },
      { animationName: SWEEP_NAME, startTime: 5, effect: { target: document.getElementById("r1") } },
      { animationName: "lc-sig-crawl", startTime: 7, effect: { target: sweep("p0") } },
    ];
    (document as unknown as { getAnimations: () => unknown[] }).getAnimations = () => anims;
    return anims;
  }

  it("sets the pane and sidebar bands' start times, and leaves other animations alone", () => {
    const anims = fakeDoc();
    expect(syncSweeps(document)).toBe(3);
    expect(anims.map((a) => a.startTime)).toEqual([0, 350, 200, 7]);
  });

  it("a minimized pane takes no column (the right pane stays one column in)", () => {
    const anims = fakeDoc();
    syncSweeps(document);
    expect(anims[1]!.startTime).toBe(350);
  });

  it("a second run moves nothing", () => {
    fakeDoc();
    syncSweeps(document);
    expect(syncSweeps(document)).toBe(0);
  });
});
