// B236 (F5): in-word hyphens drew as a wide, spaced dash ("Per - process", "multi - select").
// Measured in the gate: the copy held a plain U+002D, but the body turned on Inter's "tnum", whose
// tabular set gives the hyphen a figure-wide advance (9.1 px against 6.4 px at 14 px). The fix is at
// the source: no "tnum" on the body. This pins both halves - no tabular feature on the body, and no
// look-alike hyphen (U+2010 / U+2011) in any UI copy, which a font may draw from another face.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { appCss } from "@/__tests__/helpers/app-css";

const SRC = join(__dirname, "..", "..");

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "__tests__" || name === "generated") continue;
      files(p, out);
    } else if (/\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

describe("B236 F5 - a hyphen in UI copy draws as a hyphen", () => {
  it("the body does not turn on tabular figures (Inter's tabular hyphen is figure-wide)", () => {
    const css = appCss();
    const start = css.indexOf("\nbody {");
    const body = css.slice(start, css.indexOf("}", start)).replace(/\/\*[\s\S]*?\*\//g, "");
    const features = body.match(/font-feature-settings:\s*([^;]+);/)?.[1] ?? "";
    expect(features).toContain('"ss01"');
    expect(features).not.toContain("tnum");
    expect(body).not.toMatch(/font-variant-numeric/);
  });

  it("no UI file carries a look-alike hyphen (U+2010 / U+2011)", () => {
    const hits = files(SRC)
      .filter((f) => /[‐‑]/.test(readFileSync(f, "utf8")))
      .map((f) => relative(SRC, f));
    expect(hits).toEqual([]);
  });
});
