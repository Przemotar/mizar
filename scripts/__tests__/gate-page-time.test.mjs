// B287: the gate loads every state module first and runs the queue after, so a mock timestamp taken
// in Node at module load (`${Date.now() ...}` inside an init string, or a top-level `const now`) is
// minutes old by the time a late state renders: B276's resume modal read "19 min ago" instead of
// "7 min ago" under the full gate and passed alone. Mock times are computed in the page, when the
// state's init script runs.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const gate = join(__dirname, "..", "gate");
const states = join(gate, "states");
const files = [
  ...readdirSync(states).filter((n) => n.endsWith(".mjs")).map((n) => join(states, n)),
  join(gate, "fixtures.mjs"),
];

/**
 * B304: every `${...}` interpolation, read whole - from its `${` to the brace that closes it, across
 * lines (53-b297's HISTORY had `Date.now()` inside `JSON.stringify([...])` on lines below the `${`,
 * which a per-line regex never saw). Returns the 1-based line of each interpolation whose expression
 * calls Date.now(). A brace inside a quoted string is not counted.
 */
function clockInInterpolations(text) {
  const hits = [];
  for (let i = text.indexOf("${"); i >= 0; i = text.indexOf("${", i + 2)) {
    let depth = 1;
    let j = i + 2;
    let quote = null;
    for (; j < text.length && depth > 0; j++) {
      const c = text[j];
      if (quote) {
        if (c === "\\") j++;
        else if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'") quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
    }
    if (/Date\.now\(\)/.test(text.slice(i + 2, j))) hits.push(text.slice(0, i).split("\n").length);
  }
  return hits;
}

describe("gate states: mock times are taken in the page, not at module load", () => {
  it("no Date.now() interpolated into an init string (the whole interpolation, across lines)", () => {
    const bad = [];
    for (const f of files) {
      for (const line of clockInInterpolations(readFileSync(f, "utf8"))) bad.push(`${f.split(/[\\/]/).pop()}:${line}`);
    }
    expect(bad).toEqual([]);
  });

  it("B304: the old 53-b297 shape is caught (Date.now() on lines below the ${)", () => {
    const old = "const HISTORY = `window.__x = ${JSON.stringify([\n  { at: Date.now() - 60000, pct: 10 },\n  { at: Date.now(), pct: 12 },\n])};`;\n";
    expect(clockInInterpolations(old)).toEqual([1]);
    // the clock in the page's own code (no interpolation) is fine
    expect(clockInInterpolations("const INIT = `window.__t = Date.now() - 5000;`;")).toEqual([]);
    expect(clockInInterpolations("const s = `${'}'} ${a}`; const t = Date.now();")).toEqual([]);
  });

  it("no module-level clock in a state file", () => {
    const bad = [];
    for (const f of files.filter((x) => x.startsWith(states))) {
      readFileSync(f, "utf8").split("\n").forEach((line, i) => {
        if (/^(?:export\s+)?(?:const|let|var)\s[^=]*=[^`"']*Date\.now\(\)/.test(line)) bad.push(`${f.split(/[\\/]/).pop()}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
