// B103 (2) (owner 2026-10-09, "add B103 everywhere"): a new reply fades in - once, when it
// arrives; never the history a resume loads, rows "load older" adds above, or a row remounted
// by scrolling after its moment passed.
import { describe, expect, it } from "vitest";
import { FRESH_MS, FreshRows } from "@/lib/fresh-rows";

const all = () => true;

describe("FreshRows (B103)", () => {
  it("the first list shown is history: nothing in it is fresh", () => {
    const f = new FreshRows();
    f.observe([], all, 0);
    f.observe(["a", "b"], all, 10);
    expect(f.isFresh("a", 10) || f.isFresh("b", 10)).toBe(false);
  });

  it("a reply that lands at the end is fresh for a moment, then never again", () => {
    const f = new FreshRows();
    f.observe(["a"], all, 0);
    f.observe(["a", "b"], all, 100);
    expect(f.isFresh("b", 150)).toBe(true);
    expect(f.isFresh("b", 100 + FRESH_MS + 1)).toBe(false);
  });

  it("rows added above known ones (load older) and rows that are not replies do not fade", () => {
    const f = new FreshRows();
    f.observe(["c"], all, 0);
    f.observe(["a", "b", "c", "d", "e"], (i) => i !== 4, 50);
    expect(f.isFresh("a", 60)).toBe(false);
    expect(f.isFresh("b", 60)).toBe(false);
    expect(f.isFresh("d", 60)).toBe(true);
    expect(f.isFresh("e", 60)).toBe(false);
  });

  it("observing the same keys again (a re-render) changes nothing", () => {
    const f = new FreshRows();
    f.observe(["a"], all, 0);
    f.observe(["a", "b"], all, 100);
    f.observe(["a", "b"], all, 200);
    expect(f.isFresh("b", 200)).toBe(true);
  });

  it("a list with no known row is another conversation swapped in: history, not fresh", () => {
    const f = new FreshRows();
    f.observe(["a"], all, 0);
    f.observe(["x", "y"], all, 10);
    expect(f.isFresh("y", 20)).toBe(false);
    f.observe(["x", "y", "z"], all, 30);
    expect(f.isFresh("z", 40)).toBe(true);
  });
});
