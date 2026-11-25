// B236 (F12): one name for the app. Copy the user reads (tooltips, labels, notes, banners, dialog
// text, toasts) names the app by the product name (`PRODUCT`), never "the launcher". This scans
// the source with comments and console calls stripped, so what is left is code and the strings and
// JSX text it draws; any "the launcher" there is copy a user can see.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(__dirname, "..", "..");

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "__tests__") continue;
      files(p, out);
    } else if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** The source with comments and console calls blanked (line numbers kept). */
export function visibleCode(src: string): string {
  return (
    src
      // block comments, JSX comments included (`{/* ... */}`)
      .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
      // line comments; not the `//` inside a URL (`https://`)
      .replace(/(^|[^:"'`\\])\/\/[^\n]*/gm, "$1")
      // console calls, up to the end of the statement
      .replace(/console\.\w+\([\s\S]*?\);/g, (m) => m.replace(/[^\n]/g, " "))
  );
}

export function launcherHits(src: string): number[] {
  const lines = visibleCode(src).split("\n");
  return lines.flatMap((l, i) => (/the launcher/i.test(l) ? [i + 1] : []));
}

describe("B236 F12 - the app has one name in its copy", () => {
  it("the scan sees strings and JSX text, not comments or console calls", () => {
    expect(launcherHits(`// the launcher\n/* The launcher */\n{/* the launcher */}`)).toEqual([]);
    expect(launcherHits(`console.warn("the launcher", x);`)).toEqual([]);
    expect(launcherHits(`const u = "https://x"; // the launcher`)).toEqual([]);
    expect(launcherHits(`title="Off the launcher's list"`)).toEqual([1]);
    expect(launcherHits(`<p>\n  Remembered by the launcher.\n</p>`)).toEqual([2]);
    expect(launcherHits("const t = `The launcher reads ${x}`;")).toEqual([1]);
  });

  it('no user-visible copy says "the launcher"', () => {
    const hits = files(SRC).flatMap((f) =>
      launcherHits(readFileSync(f, "utf8")).map((n) => `${relative(SRC, f).replace(/\\/g, "/")}:${n}`),
    );
    expect(hits).toEqual([]);
  });
});
