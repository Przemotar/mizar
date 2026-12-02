// @vitest-environment jsdom
//
// B749 (found by the frame pass, B745): between a restored history's last screen and its list the
// history vanished for ~170 ms - Virtuoso keeps its first rows hidden while it measures them. The
// last screen stays over the list until a list row is really visible; this is that test.
// B762 (verified 3.12 on his restart): "visible" now also means IN THE VIEW - the list scrolls to its
// top and then its end while it takes over, so a drawn row out of view showed him an empty pane. The
// B749 cases are the same, each with its row in view; the B762 ones put it out of view.
import { describe, it, expect } from "vitest";
import { listRowsInView } from "@/lib/list-in-view";

const box = (el: Element, top: number, height: number) => {
  el.getBoundingClientRect = () => ({ top, bottom: top + height, height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
};

/** A list whose rows sit at `tops` (100 px each), seen through a view from 0 to 400 px. */
const make = (html: string, tops: number[] = []) => {
  const view = document.createElement("div");
  view.innerHTML = html;
  document.body.appendChild(view);
  box(view, 0, 400);
  view.querySelectorAll("[data-index]").forEach((row, i) => box(row, tops[i] ?? 0, 100));
  return view;
};

describe("B749: when the list shows its rows", () => {
  it("not without a list or a row", () => {
    expect(listRowsInView(null, null)).toBe(false);
    const view = make(`<div data-testid="virtuoso-item-list"></div>`);
    expect(listRowsInView(view, view)).toBe(false);
  });

  it("not while the list keeps its rows hidden to measure them", () => {
    const view = make(`<div style="visibility: hidden"><div data-testid="virtuoso-item-list"><div data-index="0">row</div></div></div>`, [0]);
    expect(listRowsInView(view, view)).toBe(false);
  });

  // B762 (his restart trace 1.12): the first row can stay hidden while a later one already shows
  it("yes when a later row is visible though the first is not", () => {
    const view = make(`<div><div data-testid="virtuoso-item-list"><div data-index="0" style="visibility: hidden">a</div><div data-index="1">b</div></div></div>`, [0, 100]);
    expect(listRowsInView(view, view)).toBe(true);
  });

  it("yes once a row is visible", () => {
    const view = make(`<div><div data-testid="virtuoso-item-list"><div data-index="0">row</div></div></div>`, [0]);
    expect(listRowsInView(view, view)).toBe(true);
  });
});

describe("B762: a drawn row out of the view is not shown", () => {
  it("not when the rows are drawn below or above the view (the pane scrolled to its top or end)", () => {
    const view = make(`<div data-testid="virtuoso-item-list"><div data-index="0">a</div><div data-index="1">b</div></div>`, [21_000, 21_100]);
    expect(listRowsInView(view, view)).toBe(false);
    const above = make(`<div data-testid="virtuoso-item-list"><div data-index="0">a</div></div>`, [-500]);
    expect(listRowsInView(above, above)).toBe(false);
  });

  it("with the last index, only the list's last row in the view counts", () => {
    const view = make(`<div data-testid="virtuoso-item-list"><div data-index="7">a</div><div data-index="8">b</div><div data-index="9">c</div></div>`, [100, 200, 450]);
    expect(listRowsInView(view, view)).toBe(true);
    expect(listRowsInView(view, view, 9)).toBe(false);
    box(view.querySelector("[data-index='9']")!, 300, 100);
    expect(listRowsInView(view, view, 9)).toBe(true);
  });
});
