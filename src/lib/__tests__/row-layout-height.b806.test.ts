// @vitest-environment jsdom
//
// B806: after a restore the newest line moved 4 px up as the list took over from the last screen.
// Rows were measured as offsetHeight (whole px) and a screen of them summed ~3 px over the drawn
// height; and Virtuoso measured its footer with getBoundingClientRect under a pane's FLIP scale.
// FAILS BEFORE: there was no fractional measure (rows were offsetHeight) and Virtuoso was unpatched.
// The frame-by-frame check is gate 89-b762 (the newest line moves at most 1 px).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rowLayoutHeight } from "@/lib/row-heights";

const row = (offset: number, style: Partial<CSSStyleDeclaration>) => {
  const el = document.createElement("div");
  Object.defineProperty(el, "offsetHeight", { value: offset });
  vi.spyOn(window, "getComputedStyle").mockReturnValue({ height: "0px", boxSizing: "content-box", paddingTop: "0px", paddingBottom: "0px", borderTopWidth: "0px", borderBottomWidth: "0px", ...style } as CSSStyleDeclaration);
  return el;
};

describe("B806 - a row's layout height, fractional", () => {
  afterEach(() => vi.restoreAllMocks());

  it("takes the used height, not the whole-pixel offsetHeight", () => {
    expect(rowLayoutHeight(row(103, { height: "103.172px" }))).toBeCloseTo(103.172, 3);
  });

  it("adds padding and border back to a content-box height (offsetHeight is the border box)", () => {
    expect(rowLayoutHeight(row(120, { height: "103.5px", paddingTop: "8px", paddingBottom: "8px", borderTopWidth: "0.5px" }))).toBeCloseTo(120, 3);
    expect(rowLayoutHeight(row(104, { height: "103.6px", boxSizing: "border-box", paddingTop: "8px" }))).toBeCloseTo(103.6, 3);
  });

  it("falls back to offsetHeight when the computed height is no number or off by a pixel or more", () => {
    expect(rowLayoutHeight(row(88, { height: "auto" }))).toBe(88);
    expect(rowLayoutHeight(row(88, { height: "96px" }))).toBe(88);
  });

  it("Virtuoso is patched to measure layout sizes (its footer under a FLIP scale)", () => {
    const req = createRequire(import.meta.url);
    const dist = dirname(req.resolve("react-virtuoso"));
    for (const f of ["index.mjs", "index.cjs"]) {
      const src = readFileSync(join(dist, f), "utf8");
      expect(src, f).toMatch(/instanceof HTMLElement\s*&&\s*t\s*!==\s*t\.ownerDocument\.documentElement\)\s*return e\s*===\s*"width"\s*\?\s*t\.offsetWidth\s*:\s*t\.offsetHeight/);
    }
  });
});
