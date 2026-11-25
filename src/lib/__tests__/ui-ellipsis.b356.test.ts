// B356 (b): the app writes a trailing ellipsis as one character (…), as its "Choose…" buttons do;
// a few status lines still spelled three dots. A source scan keeps new ones out of UI strings.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === "__tests__" || n === "generated" ? [] : files(p);
    return /\.(tsx?)$/.test(n) && !/\.test\./.test(n) ? [p] : [];
  });
}
// a word, then three dots, then the end of a string literal or of a JSX text run
const THREE_DOTS = /[A-Za-z}]\s?\.\.\.(?=["`<]|\s*$)/;

describe("B356 (b) - one ellipsis character in UI text", () => {
  it("no UI string ends a word with three dots", () => {
    const hits = files(ROOT).flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .map((l, i) => ({ l, i }))
        .filter(({ l }) => THREE_DOTS.test(l) && !/^\s*(\/\/|\*|\/\*)/.test(l) && !/console\./.test(l))
        .map(({ l, i }) => `${f.slice(ROOT.length + 1)}:${i + 1}: ${l.trim()}`),
    );
    expect(hits).toEqual([]);
  });
});
