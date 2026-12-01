// T1843 visual audit H5 + M16 (s850): the command palette scrolled sideways - a row was `w-full`
// PLUS 8 px side margins and a long subtitle pushed the kind column past the edge - and one kind
// read "samouczek" in an English UI. jsdom does no layout, so the contract is pinned where it lives:
// the row grid and the list's overflow in the stylesheet, the kind labels in the component.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appCss } from "@/__tests__/helpers/app-css";

const SRC = join(__dirname, "..", "..");
const read = (rel: string) => readFileSync(join(SRC, rel), "utf8");

function rule(css: string, selector: string): string {
  const i = css.indexOf(`${selector} {`);
  expect(i, `${selector} not found`).toBeGreaterThanOrEqual(0);
  return css.slice(i, css.indexOf("}", i));
}

describe("T1843 H5 - the palette list never scrolls sideways", () => {
  const css = appCss();
  it("a row is a three-column grid whose middle column may shrink to zero", () => {
    const row = rule(css, ".lc-palette-row");
    expect(row).toContain("display: grid");
    expect(row).toContain("grid-template-columns: auto minmax(0, 1fr) auto");
    expect(row).toContain("width: calc(100% - 16px)");
  });
  it("the list hides horizontal overflow", () => {
    expect(rule(css, ".lc-palette-list")).toContain("overflow-x: hidden");
  });
  it("the row is not also `w-full` (full width + margins = wider than the list)", () => {
    expect(read("components/command-palette/CommandPalette.tsx")).not.toMatch(/lc-palette-row w-full/);
  });
});

describe("T1843 M16 - kind labels are English", () => {
  it("says help and settings, not samouczek and widok", () => {
    const src = read("components/command-palette/CommandPalette.tsx");
    expect(src).toContain('return "help";');
    // B236 (F34): the row shows the category only, no "action ·" prefix
    expect(src).not.toContain('"action · ');
    expect(src).not.toMatch(/samouczek|widok/);
  });
});
