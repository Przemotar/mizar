// B174 (DESIGN 3b, the owner's B155 rule: amber means exactly one thing, "needs you" - "not focus
// rings"): the focus ring token was amber in both base themes. It is neutral now.
//
// FAILS BEFORE: `--ring` was amber-600 / amber-700 and `--focus-ring-color` amber-600.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// B191: the theme blocks live in theme/tokens.css; styles.css keeps the @theme alias.
const css =
  readFileSync(join(__dirname, "..", "..", "styles.css"), "utf8") +
  readFileSync(join(__dirname, "..", "..", "theme", "tokens.css"), "utf8");
// B190: the named variants are gone, so every theme in the file is checked.

describe("B174 - focus is never amber", () => {
  it("no --ring or --focus-ring-color is amber", () => {
    const tokens = [...css.matchAll(/--(?:ring|focus-ring-color):\s*([^;]+);/g)];
    expect(tokens.length).toBeGreaterThanOrEqual(3);
    for (const m of tokens) {
      expect(m[1], m[0]).not.toMatch(/amber/);
    }
  });
});
