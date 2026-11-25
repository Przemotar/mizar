// T1638 / R3 (s829) — the arithmetic behind the draggable pane boundaries.
//
// A resize bug here is not cosmetic: a template that sums to more than 100 % pushes a live session
// off the window, and one that lets a track reach 0 hides it entirely while the session keeps
// running and billing. So the invariants are tested, not assumed.

import { describe, it, expect } from "vitest";
import {
  gridCorner,
  gridTopRow,
  handleExtents,
  MIN_FRACTION,
  boundaryCount,
  boundaryOffset,
  defaultSizes,
  resizeBoundary,
  sanitize,
  template,
} from "@/lib/pane-sizes";

describe("defaultSizes", () => {
  it("restates the shipped CSS templates — every layout an EVEN split (s839 obs 12)", () => {
    expect(defaultSizes(2)).toEqual({ cols: [50, 50], rows: [100] });
    // Layout 3 was a 60/40 with a full-height left pane until s839; the owner's rule is now that
    // a default layout gives every tile the same share.
    // s841 obs 16 (owner): three tiles are two equal columns with the right one split in half.
    expect(defaultSizes(3)).toEqual({ cols: [50, 50], rows: [50, 50] });
    expect(defaultSizes(4)).toEqual({ cols: [50, 50], rows: [50, 50] });
    expect(defaultSizes(6).cols.length).toBe(3);
    // One pane has nothing to drag.
    expect(boundaryCount(defaultSizes(1).cols)).toBe(0);
    expect(boundaryCount(defaultSizes(1).rows)).toBe(0);
  });

  it("every default sums to exactly 100 on both axes", () => {
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 12]) {
      const s = defaultSizes(n);
      // T1805: past six there is still a slot for every pane.
      expect(s.cols.length * s.rows.length).toBeGreaterThanOrEqual(n);
      expect(s.cols.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 6);
      expect(s.rows.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 6);
    }
  });
});

describe("resizeBoundary", () => {
  it("moves one boundary and leaves every other track untouched", () => {
    const out = resizeBoundary([25, 25, 50], 0, 10);
    expect(out).toEqual([35, 15, 50]);
  });

  it("conserves the total no matter how many drags", () => {
    let f = [100 / 3, 100 / 3, 100 / 3];
    for (const d of [7, -19, 40, -3, 100, -100, 2.5]) {
      f = resizeBoundary(f, 0, d);
      f = resizeBoundary(f, 1, -d / 2);
      expect(f.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 6);
    }
  });

  it("clamps at the minimum instead of collapsing a pane — and parks AT the limit", () => {
    // Dragging far past the edge must leave the handle at the limit, not ignore the gesture:
    // an unresponsive handle reads as broken.
    const out = resizeBoundary([50, 50], 0, -999);
    expect(out[0]).toBe(MIN_FRACTION);
    expect(out[1]).toBe(100 - MIN_FRACTION);
    const other = resizeBoundary([50, 50], 0, 999);
    expect(other[0]).toBe(100 - MIN_FRACTION);
    expect(other[1]).toBe(MIN_FRACTION);
  });

  it("a boundary index that does not exist changes nothing", () => {
    const f = [50, 50];
    expect(resizeBoundary(f, 1, 10)).toBe(f);
    expect(resizeBoundary(f, -1, 10)).toBe(f);
    expect(resizeBoundary([100], 0, 10)).toEqual([100]);
  });

  it("a non-finite delta is refused rather than writing NaN into the template", () => {
    expect(resizeBoundary([50, 50], 0, Number.NaN)).toEqual([50, 50]);
  });
});

describe("template + boundaryOffset", () => {
  it("renders a grid template a browser accepts", () => {
    // `fr`, not `%`: percentage tracks ignore the grid's gutters and overflow the row (s839).
    expect(template([60, 40])).toBe("60fr 40fr");
    expect(template([100 / 3, 100 / 3, 100 / 3])).toBe("33.33fr 33.33fr 33.33fr");
  });

  it("places each handle at the cumulative edge it sits on", () => {
    expect(boundaryOffset([60, 40], 0)).toBe(60);
    expect(boundaryOffset([25, 25, 50], 0)).toBe(25);
    expect(boundaryOffset([25, 25, 50], 1)).toBe(50);
  });
});

describe("sanitize — a stored snapshot is untrusted input", () => {
  it("keeps a sane snapshot", () => {
    expect(sanitize({ cols: [70, 30], rows: [40, 60] }, 4)).toEqual({ cols: [70, 30], rows: [40, 60] });
  });

  it("falls back to the defaults for every shape that would break the grid", () => {
    const d4 = defaultSizes(4);
    // wrong arity for this pane count (a 6-pane snapshot read back as 4 panes)
    expect(sanitize({ cols: [33, 33, 34], rows: [50, 50] }, 4).cols).toEqual(d4.cols);
    // does not sum to 100 — the grid would be short or overflowing
    expect(sanitize({ cols: [70, 70], rows: [50, 50] }, 4).cols).toEqual(d4.cols);
    // a collapsed track: the session would still run, invisibly
    expect(sanitize({ cols: [99, 1], rows: [50, 50] }, 4).cols).toEqual(d4.cols);
    // junk of every kind
    expect(sanitize({ cols: ["70", "30"], rows: [50, 50] }, 4).cols).toEqual(d4.cols);
    expect(sanitize({ cols: [Number.NaN, 100], rows: [50, 50] }, 4).cols).toEqual(d4.cols);
    expect(sanitize(null, 4)).toEqual(d4);
    expect(sanitize("nonsense", 4)).toEqual(d4);
  });

  it("accepts thirds despite their rounding noise", () => {
    const thirds = defaultSizes(6);
    expect(sanitize(thirds, 6)).toEqual(thirds);
  });

  it("sanitises each axis independently — a broken row list does not discard good columns", () => {
    const out = sanitize({ cols: [70, 30], rows: [1, 99] }, 4);
    expect(out.cols).toEqual([70, 30]);
    expect(out.rows).toEqual(defaultSizes(4).rows);
  });
});

// B106 (owner 2026-10-09, his screenshot of 5 panes): the row handle's hover line ran across the
// tall left pane - only the 3-pane layout knew to start it right of the pane spanning both rows.
describe("handleExtents (B106)", () => {
  it("a two-row grid starts the row handle right of every full-height pane", () => {
    const third = 100 / 3;
    expect(handleExtents(5, [third, third, third], [50, 50]).rowFromPct).toBeCloseTo(third);
    expect(handleExtents(3, [40, 60], [50, 50]).rowFromPct).toBe(40);
    expect(handleExtents(7, [25, 25, 25, 25], [50, 50]).rowFromPct).toBe(25);
    expect(handleExtents(4, [50, 50], [50, 50]).rowFromPct).toBe(0);
    expect(handleExtents(6, [30, 30, 40], [50, 50]).rowFromPct).toBe(0);
  });

  it("a column handle stops above a last pane that spans the end of the last row", () => {
    const e = handleExtents(10, [25, 25, 25, 25], [30, 30, 40]);
    expect(e.colToPct(0)).toBe(100);
    expect(e.colToPct(1)).toBe(60);
    expect(e.colToPct(2)).toBe(60);
    expect(handleExtents(9, [30, 30, 40], [30, 30, 40]).colToPct(1)).toBe(100);
  });
});

describe("B155 gridCorner: which pane holds the grid's top corners", () => {
  it("one pane holds both; two and three panes put slot 2 at the top right", () => {
    expect(gridCorner(1, 1, 1, null)).toBe("tl tr");
    expect(gridCorner(1, 2, 2, null)).toBe("tl");
    expect(gridCorner(2, 2, 2, null)).toBe("tr");
    expect(gridCorner(2, 3, 2, null)).toBe("tr");
    expect(gridCorner(3, 3, 2, null)).toBeUndefined();
  });
  it("a 3x2 grid's top right is slot 3, a 4x2 grid's slot 4", () => {
    expect(gridCorner(3, 6, 3, null)).toBe("tr");
    expect(gridCorner(2, 6, 3, null)).toBeUndefined();
    expect(gridCorner(4, 7, 4, null)).toBe("tr");
  });
  it("solo: the solo pane holds both corners, the parked ones none; minimized panes none", () => {
    expect(gridCorner(2, 3, 2, true)).toBe("tl tr");
    expect(gridCorner(1, 3, 2, false)).toBeUndefined();
    expect(gridCorner(undefined, 3, 2, null)).toBeUndefined();
  });
});

describe("B213 gridTopRow: whose header drags the window", () => {
  it("THE REPORT: four panes, the bottom-right one drags its pane, not the window", () => {
    expect([1, 2, 3, 4].map((slot) => gridTopRow(slot, 4, 2, null))).toEqual([true, true, false, false]);
  });
  it("three panes (the left one spans both rows): its header is in the top row", () => {
    expect([1, 2, 3].map((slot) => gridTopRow(slot, 3, 2, null))).toEqual([true, true, false]);
  });
  it("six panes in three columns; one pane; solo", () => {
    expect([1, 2, 3, 4, 5, 6].map((slot) => gridTopRow(slot, 6, 3, null))).toEqual([true, true, true, false, false, false]);
    expect(gridTopRow(1, 1, 1, null)).toBe(true);
    expect(gridTopRow(4, 4, 2, true)).toBe(true);
    expect(gridTopRow(1, 4, 2, false)).toBe(false);
  });
});
