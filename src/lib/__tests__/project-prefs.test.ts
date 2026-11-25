import { describe, it, expect } from "vitest";
import {
  PROJECT_PALETTE,
  DEALING_ORDER,
  LIGHT_TIER,
  ALL_PROJECT_COLOURS,
  autoColor,
  resolveProjectColor,
  orderProjects,
  moveInOrder,
} from "../project-prefs";

describe("resolveProjectColor", () => {
  it("user override wins over toml and auto", () => {
    expect(resolveProjectColor("alpha", "red", "#123456")).toBe("#123456");
  });

  it("maps agents.toml preset names to palette hex", () => {
    const blue = ALL_PROJECT_COLOURS.find((c) => c.name === "blue")!.hex;
    expect(resolveProjectColor("repo", "blue")).toBe(blue);
    expect(resolveProjectColor("repo", "BLUE")).toBe(blue); // case-insensitive
  });

  it("passes through #hex toml colors verbatim", () => {
    expect(resolveProjectColor("x", "#abcdef")).toBe("#abcdef");
  });

  it("'black' (historic no-color) falls through to auto", () => {
    expect(resolveProjectColor("chef", "black")).toBe(autoColor("chef"));
  });

  it("unknown preset falls through to auto", () => {
    expect(resolveProjectColor("x", "vermilion")).toBe(autoColor("x"));
  });

  it("auto color is stable for the same id and never amber/red", () => {
    const amber = ALL_PROJECT_COLOURS.find((c) => c.name === "amber")!.hex;
    const red = ALL_PROJECT_COLOURS.find((c) => c.name === "red")!.hex;
    for (const id of ["alpha", "repo", "beta", "chef", "a", "zz-9"]) {
      expect(autoColor(id)).toBe(autoColor(id));
      expect(autoColor(id)).not.toBe(amber);
      expect(autoColor(id)).not.toBe(red);
    }
  });
});

describe("orderProjects", () => {
  it("keeps natural order with no saved order", () => {
    expect(orderProjects(["a", "b", "c"], [])).toEqual(["a", "b", "c"]);
  });

  it("saved order first, unknown saved ids dropped, new ids appended", () => {
    expect(orderProjects(["a", "b", "c", "d"], ["c", "ghost", "a"])).toEqual(["c", "a", "b", "d"]);
  });
});

describe("moveInOrder", () => {
  it("moves an item up and returns the full materialized list", () => {
    expect(moveInOrder(["a", "b", "c"], [], "c", "up")).toEqual(["a", "c", "b"]);
  });

  it("moves an item down", () => {
    expect(moveInOrder(["a", "b", "c"], [], "a", "down")).toEqual(["b", "a", "c"]);
  });

  it("returns null at the edges and for unknown ids", () => {
    expect(moveInOrder(["a", "b"], [], "a", "up")).toBeNull();
    expect(moveInOrder(["a", "b"], [], "b", "down")).toBeNull();
    expect(moveInOrder(["a", "b"], [], "ghost", "up")).toBeNull();
  });

  it("respects an existing saved order as the starting point", () => {
    // saved order [c, a, b]; moving b up swaps it with a.
    expect(moveInOrder(["a", "b", "c"], ["c", "a", "b"], "b", "up")).toEqual(["c", "b", "a"]);
  });
});

describe("B155: amber is reserved for the attention signal", () => {
  it("amber and orange leave the swatches", () => {
    expect(PROJECT_PALETTE.map((c) => c.name)).not.toContain("amber");
    expect(PROJECT_PALETTE.map((c) => c.name)).not.toContain("orange");
    expect(PROJECT_PALETTE.map((c) => c.hex)).not.toContain(ALL_PROJECT_COLOURS.find((c) => c.name === "amber")!.hex);
  });
  // B230 (the maintainer's pick C): 28 swatches in two tiers, every one different, dealt with tiers interleaved
  it("B230: 28 distinct swatches, light then deep, and a dealing order that uses each once", () => {
    expect(PROJECT_PALETTE.length).toBe(28);
    expect(new Set(PROJECT_PALETTE.map((c) => c.hex)).size).toBe(28);
    expect(new Set(DEALING_ORDER).size).toBe(28);
    expect([...DEALING_ORDER].sort()).toEqual(PROJECT_PALETTE.map((c) => c.hex).sort());
    expect(PROJECT_PALETTE.slice(0, 14)).toEqual(LIGHT_TIER);
  });
  it("a project already set to one keeps it", () => {
    const amber = ALL_PROJECT_COLOURS.find((c) => c.name === "amber")!.hex;
    expect(resolveProjectColor("alpha", "amber")).toBe(amber);
    expect(resolveProjectColor("alpha", undefined, amber)).toBe(amber);
  });
});

describe("B155 review: new projects never get orange", () => {
  it("no auto colour is amber, orange or red; orange's slot went to indigo only", () => {
    const hexOf = (n: string) => ALL_PROJECT_COLOURS.find((c) => c.name === n)!.hex;
    const banned = [hexOf("amber"), hexOf("orange"), hexOf("red")];
    const ids = Array.from({ length: 300 }, (_, i) => `project-${i}`);
    expect(ids.some((id) => banned.includes(autoColor(id)))).toBe(false);
    expect(ids.some((id) => autoColor(id) === hexOf("indigo"))).toBe(true);
  });
  it("every other auto colour stays where it was (the pool keeps its length and order)", () => {
    // the pool before the review: blue, green, cyan, purple, pink, orange, teal, gray
    const before = ["blue", "green", "cyan", "purple", "pink", "orange", "teal", "gray"].map(
      (n) => ALL_PROJECT_COLOURS.find((c) => c.name === n)!.hex,
    );
    const orange = ALL_PROJECT_COLOURS.find((c) => c.name === "orange")!.hex;
    for (let i = 0; i < 300; i++) {
      const id = `project-${i}`;
      let h = 0;
      for (let k = 0; k < id.length; k++) h = (h * 31 + id.charCodeAt(k)) >>> 0;
      const was = before[h % before.length];
      if (was !== orange) expect(autoColor(id)).toBe(was);
    }
  });
});
