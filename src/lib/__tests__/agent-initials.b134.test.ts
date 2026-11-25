// B134 (owner 2026-10-12: "with many agents it is hard to tell which window is which"): the two
// letters a pane and its panel row show for an agent, and a text colour that stays legible on the
// agent's colour.
import { describe, it, expect } from "vitest";
import { agentInitials, inkOn } from "../agent-initials";
import { PROJECT_PALETTE } from "../project-prefs";

describe("B134 - agent initials", () => {
  it.each([
    ["delta-ops", "DO"],
    ["sandbox", "SA"],
    ["gamma-relay", "GR"],
    ["alpha_beta_map", "AB"],
    ["a", "A"],
  ])("%s -> %s", (name, want) => {
    expect(agentInitials(name)).toBe(want);
  });

  it("dark ink on a light colour, white on a dark one", () => {
    expect(inkOn("#f5d76e")).toBe("#141414");
    expect(inkOn("#2b3a67")).toBe("#ffffff");
    expect(inkOn("not a colour")).toBe("#ffffff");
  });

  // Found by the B230 renders: white initials at 2.64:1 on the purple swatch. The ink is the one
  // with the higher contrast, and every Project settings swatch reaches 4.5:1 with its ink.
  it("picks the ink with the higher contrast on every swatch", () => {
    const lum = (hex: string) => {
      const n = parseInt(hex.slice(1), 16);
      const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
    expect(inkOn("#c084fc")).toBe("#141414");
    for (const hex of ["#60a5fa", "#4ade80", "#22d3ee", "#c084fc", "#f472b6", "#2dd4bf", "#f87171", "#9ca3af", "#818cf8", ...PROJECT_PALETTE.map((c) => c.hex)]) {
      expect(ratio(hex, inkOn(hex))).toBeGreaterThanOrEqual(4.5);
    }
  });
});
