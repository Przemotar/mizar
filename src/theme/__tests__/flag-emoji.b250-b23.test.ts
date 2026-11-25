// B250 B23 (QA run C25): a flag emoji (🇯🇵) drew as the letters "JP" on Windows - Segoe UI Emoji
// has no flag glyphs. The app bundles a flags-only face that covers the regional indicators and
// nothing else, first in the stacks on Windows only. The rendered check (one glyph, other emoji
// untouched, macOS unchanged) is the gate state 250-b23-flag-emoji-* (scripts/gate/states/41).
import { describe, it, expect } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";

const ROOT = join(__dirname, "..", "..", "..");
const cssPath = join(ROOT, "src", "theme", "flag-emoji.css");
const css = readFileSync(cssPath, "utf8");
const styles = readFileSync(join(ROOT, "src", "styles.css"), "utf8");
const main = readFileSync(join(ROOT, "src", "main.tsx"), "utf8");

const block = (selector: string): string => {
  const at = css.indexOf(selector);
  expect(at, `${selector} block`).toBeGreaterThanOrEqual(0);
  return css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
};
const decl = (body: string, prop: string): string | undefined =>
  body.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+);`))?.[1]?.trim();
/** The `@theme` stacks in styles.css, which the Windows override must repeat after the flag face. */
const themeStack = (name: string): string | undefined => decl(styles.slice(styles.indexOf("@theme {")), name);

describe("B250 B23: the bundled flag-emoji face", () => {
  const face = block("@font-face");

  it("covers the regional indicators only, swaps, and ships as a small woff2", () => {
    expect(decl(face, "unicode-range")).toBe("U+1F1E6-1F1FF");
    expect(decl(face, "font-display")).toBe("swap");
    // Twemoji's 1 em flag scaled to the ~1.23 em of the system emoji beside it.
    expect(decl(face, "size-adjust")).toBe("120%");
    const url = decl(face, "src")?.match(/url\("([^"]+)"\)\s*format\("woff2"\)/)?.[1];
    expect(url).toBeDefined();
    const size = statSync(join(dirname(cssPath), url!)).size;
    expect(size).toBeGreaterThan(10_000);
    expect(size).toBeLessThan(120_000);
    expect(statSync(join(ROOT, "src", "assets", "fonts", "LICENSE-twemoji-flags.md")).isFile()).toBe(true);
  });

  it("is first in the body, display and mono stacks on Windows, and nowhere else", () => {
    const family = decl(face, "font-family");
    expect(family).toBe('"Mizar Flags"');
    const win = block('html[data-platform="win"]');
    for (const name of ["--font-body", "--font-display", "--font-mono"]) {
      // The rest of the stack is the @theme one, so a later font change cannot leave Windows behind.
      expect(decl(win, name)).toBe(`${family}, ${themeStack(name)}`);
    }
    // Only the Windows block names the face: macOS keeps Apple's own flags.
    expect(css.split('"Mizar Flags"').length - 1).toBe(4);
    expect(styles).toContain('@import "./theme/flag-emoji.css";');
    expect(themeStack("--font-body")).not.toContain("Mizar Flags");
  });

  it("main.tsx puts the platform on <html> before the first render", () => {
    const set = main.indexOf("document.documentElement.dataset.platform");
    expect(set).toBeGreaterThan(0);
    expect(set).toBeLessThan(main.indexOf("createRoot"));
  });
});
