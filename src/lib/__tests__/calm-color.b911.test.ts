import { describe, expect, it } from "vitest";
import { calmColor, oklab } from "../calm-color";
import { DEEP_TIER, LIGHT_TIER, PROJECT_PALETTE } from "../project-prefs";

const at = (hex: string) => {
  const [l, a, b] = oklab(calmColor(hex))!;
  return { l, c: Math.hypot(a, b), h: Math.atan2(b, a) };
};

describe("calmColor (B911: no project's colour shouts over another)", () => {
  it("one lightness and one strength for each row of the palette", () => {
    for (const { hex } of LIGHT_TIER) expect(at(hex).l).toBeCloseTo(0.76, 1);
    for (const { hex } of DEEP_TIER) expect(at(hex).l).toBeCloseTo(0.64, 1);
    for (const { hex } of PROJECT_PALETTE) expect(at(hex).c).toBeLessThan(0.1);
  });
  it("keeps the hue, and keeps every swatch apart from every other", () => {
    for (const { hex, name } of PROJECT_PALETTE) {
      if (/grey|slate/.test(name)) continue;
      const [, a, b] = oklab(hex)!;
      const d = Math.abs(at(hex).h - Math.atan2(b, a));
      expect(Math.min(d, 2 * Math.PI - d)).toBeLessThan(0.08);
    }
    expect(new Set(PROJECT_PALETTE.map((c) => calmColor(c.hex))).size).toBe(PROJECT_PALETTE.length);
  });
  it("a grey stays a grey, and what is no hex colour goes through", () => {
    expect(at("#9ca3af").c).toBeLessThan(0.01);
    expect(calmColor("var(--fg-muted)")).toBe("var(--fg-muted)");
  });
});
