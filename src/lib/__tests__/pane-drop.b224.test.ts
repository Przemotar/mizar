// B224: the drop hit-test - a gap between panes inserts, a pane's middle swaps (docs/redesign/b224/SPEC.md).
import { describe, it, expect } from "vitest";
import { dropTargetAt, insertIndex, rowsOf, INSERT_ZONE_PX, type PaneRect } from "@/lib/pane-drop";

// Six panes, 3 x 2, each 600 x 500 with a 6 px gap: row 1 tops at 0, row 2 at 506.
const W = 600, H = 500, G = 6;
const six: PaneRect[] = Array.from({ length: 6 }, (_, i) => ({
  tabId: `p${i + 1}`,
  left: (i % 3) * (W + G),
  top: Math.floor(i / 3) * (H + G),
  width: W,
  height: H,
}));
const gap12 = W + G / 2; // the centre line between places 1 and 2

describe("rowsOf", () => {
  it("groups panes sharing a top (+-2 px) and orders each row left to right", () => {
    const jitter = six.map((p, i) => (i === 1 ? { ...p, top: p.top + 2 } : p));
    expect(rowsOf(jitter)).toEqual([[0, 1, 2], [3, 4, 5]]);
    expect(rowsOf([six[2]!, six[0]!, six[1]!])).toEqual([[1, 2, 0]]);
  });
});

describe("insertIndex", () => {
  it("is the place the dragged pane takes, null for its own place", () => {
    expect(insertIndex(1, 5)).toBe(1); // the sixth in front of the second
    expect(insertIndex(4, 0)).toBe(3); // the first in front of the fifth: the others shift left
    expect(insertIndex(5, 5)).toBeNull(); // in front of itself
    expect(insertIndex(6, 5)).toBeNull(); // right after itself
  });
});

describe("dropTargetAt", () => {
  it("the gap between places 1 and 2 inserts the sixth pane at place 2, with the gap's box", () => {
    expect(dropTargetAt({ x: gap12, y: 250 }, six, "p6")).toEqual({
      kind: "insert",
      index: 1,
      gap: { x: gap12, top: 0, height: H },
    });
  });

  it("the zone reaches 40 px to each side of the gap's centre line, not further", () => {
    expect(dropTargetAt({ x: gap12 - INSERT_ZONE_PX, y: 100 }, six, "p6")?.kind).toBe("insert");
    expect(dropTargetAt({ x: gap12 + INSERT_ZONE_PX, y: 100 }, six, "p6")?.kind).toBe("insert");
    expect(dropTargetAt({ x: gap12 - INSERT_ZONE_PX - 2, y: 100 }, six, "p6")).toEqual({ kind: "swap", tabId: "p1" });
    expect(dropTargetAt({ x: gap12 + INSERT_ZONE_PX + 2, y: 100 }, six, "p6")).toEqual({ kind: "swap", tabId: "p2" });
  });

  it("the grid's outer edges insert at a row's start; only the last row has an end zone", () => {
    expect(dropTargetAt({ x: 10, y: 100 }, six, "p6")).toMatchObject({ kind: "insert", index: 0, gap: { x: 0 } });
    expect(dropTargetAt({ x: 10, y: 700 }, six, "p1")).toMatchObject({ kind: "insert", index: 2, gap: { top: 506 } });
    const rightEdge = 3 * W + 2 * G;
    // row 1's right edge is the same place in the order as row 2's start: no zone there, a swap
    expect(dropTargetAt({ x: rightEdge - 10, y: 100 }, six, "p6")).toEqual({ kind: "swap", tabId: "p3" });
    // the last row's right edge: the end of the order
    expect(dropTargetAt({ x: rightEdge - 10, y: 700 }, six, "p1")).toMatchObject({ kind: "insert", index: 5, gap: { x: rightEdge, top: 506 } });
  });

  it("a pane's middle swaps; the dragged pane's own place is nothing", () => {
    expect(dropTargetAt({ x: 900, y: 750 }, six, "p6")).toEqual({ kind: "swap", tabId: "p5" });
    expect(dropTargetAt({ x: 900, y: 750 }, six, "p5")).toBeNull();
  });

  it("a gap next to the dragged pane is a no-op, not an insert or a swap", () => {
    // p6 is the last of row 2: the gap between p5 and p6 and row 2's right edge both put it where it is
    expect(dropTargetAt({ x: 2 * W + G + G / 2 - 3, y: 750 }, six, "p6")).toBeNull();
    expect(dropTargetAt({ x: 3 * W + 2 * G - 5, y: 750 }, six, "p6")).toBeNull();
  });

  it("outside every pane and every zone is nothing", () => {
    expect(dropTargetAt({ x: 900, y: 5000 }, six, "p6")).toBeNull();
    expect(dropTargetAt({ x: -200, y: 100 }, six, "p6")).toBeNull();
  });

  // fillSpans: in layouts 3, 5 and 7 the first pane spans both rows; the bottom row starts next to it
  const tall = (cols: number, n: number): PaneRect[] =>
    Array.from({ length: n }, (_, i) => {
      if (i === 0) return { tabId: "t1", left: 0, top: 0, width: W, height: 2 * H + G };
      const row = i < cols ? 0 : 1;
      const col = row === 0 ? i : i - cols + 1;
      return { tabId: `t${i + 1}`, left: col * (W + G), top: row * (H + G), width: W, height: H };
    });
  const inner = W + G / 2; // the gap line between the tall pane and the next column

  it("layout 3: the tall pane's row, then the stacked pane's inner left edge as a gap", () => {
    const three = tall(2, 3);
    expect(dropTargetAt({ x: inner, y: 250 }, three, "t3")).toMatchObject({ kind: "insert", index: 1, gap: { x: inner, height: H } });
    expect(dropTargetAt({ x: inner, y: 750 }, three, "t1")).toMatchObject({ kind: "insert", index: 1, gap: { x: inner, top: H + G } });
    expect(dropTargetAt({ x: inner + 30, y: 750 }, three, "t2")).toBeNull(); // in front of t3 = where t2 already is
    expect(dropTargetAt({ x: 900, y: 250 }, three, "t3")).toEqual({ kind: "swap", tabId: "t2" });
    // row 1's right edge has no zone (row 2 follows); the last row's right edge is the end
    expect(dropTargetAt({ x: 2 * W + G - 10, y: 250 }, three, "t1")).toEqual({ kind: "swap", tabId: "t2" });
    expect(dropTargetAt({ x: 2 * W + G - 10, y: 750 }, three, "t1")).toMatchObject({ kind: "insert", index: 2 });
  });

  it("layout 5: the bottom row's inner left edge inserts at place 4, its right edge at the end", () => {
    const five = tall(3, 5);
    expect(dropTargetAt({ x: inner + 20, y: 750 }, five, "t2")).toMatchObject({ kind: "insert", index: 2, gap: { x: inner, top: H + G } });
    expect(dropTargetAt({ x: 2 * W + G + G / 2, y: 750 }, five, "t1")).toMatchObject({ kind: "insert", index: 3 });
    expect(dropTargetAt({ x: 3 * W + 2 * G - 10, y: 750 }, five, "t1")).toMatchObject({ kind: "insert", index: 4, gap: { x: 3 * W + 2 * G } });
    expect(dropTargetAt({ x: 3 * W + 2 * G - 10, y: 250 }, five, "t1")).toEqual({ kind: "swap", tabId: "t3" });
    // the tall pane's lower half is a swap with it; its outer left edge in row 2's band is place 1
    expect(dropTargetAt({ x: 300, y: 750 }, five, "t4")).toEqual({ kind: "swap", tabId: "t1" });
    expect(dropTargetAt({ x: 10, y: 250 }, five, "t4")).toMatchObject({ kind: "insert", index: 0 });
  });

  it("layout 7: every place in the order resolves from one zone only, the bottom row's edges included", () => {
    const seven = tall(4, 7);
    const seen = new Map<number, string>();
    for (const y of [250, 750]) {
      let prev = "";
      for (let x = -10; x <= 4 * W + 3 * G + 10; x++) {
        const hit = dropTargetAt({ x, y }, seven, "t1"); // the tall pane dragged: places 2..7 and the end
        const key = hit?.kind === "insert" ? `${hit.index}@${hit.gap.x},${hit.gap.top}` : "";
        if (key && key !== prev && hit?.kind === "insert") {
          expect(seen.get(hit.index) ?? key, `place ${hit.index} from two zones`).toBe(key);
          seen.set(hit.index, key);
        }
        prev = key;
      }
    }
    expect([...seen.keys()].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(seen.get(3)).toBe(`3@${inner},${H + G}`); // row 2 starts next to the tall pane
    expect(seen.get(6)).toBe(`6@${4 * W + 3 * G},${H + G}`); // the end: the bottom row's right edge
  });
});
