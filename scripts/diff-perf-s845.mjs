#!/usr/bin/env node
/**
 * diff-perf-s845.mjs — what the WORD-level compare method costs the diff renderer (L16 point 4).
 *
 * The card's question is not "is word diff nicer" (the owner settled that: a 3-character edit in a
 * 500-character line has to be visible). It is "what does it cost on a big diff", because
 * `DiffView` draws inside a scrolling pane and s839 already had to cap the line count for exactly
 * that reason.
 *
 * It calls the renderer's OWN engine (`computeLineInformation`, the function `ReactDiffViewer`
 * runs on every render) rather than a re-implementation, over three shapes:
 *   - the owner's case: one 500-character line, three characters changed at its start;
 *   - a 500-line file with 50 changed lines (the card's "500-line diff");
 *   - a 500-line file with every line changed (the worst case the cap would ever let through).
 *
 * Usage: node scripts/diff-perf-s845.mjs [--runs N]
 * It prints a table; it has no verdict line, because it is a measurement, not a gate.
 */
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The package publishes only its root in `exports`, so the engine module is reached by PATH -
// deliberately the file the bundled component imports, not a copy of its logic.
const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE = join(
  HERE,
  "..",
  "node_modules",
  "react-diff-viewer-continued",
  "lib",
  "esm",
  "src",
  "compute-lines.js",
);
const { computeLineInformation } = await import(pathToFileURL(ENGINE).href);

const RUNS = (() => {
  const i = process.argv.indexOf("--runs");
  return i > -1 ? parseInt(process.argv[i + 1], 10) : 20;
})();

const LONG_OLD =
  "- **When** " + "the same long sentence carried on and on with no line break at all. ".repeat(7);
const LONG_NEW = LONG_OLD.replace("- **When**", "16. **When**");

const line = (i) => `line ${i}: some ordinary content with a path tools/claude-launcher/src/x${i}.ts`;
const file500Old = Array.from({ length: 500 }, (_, i) => line(i)).join("\n");
const file500New50 = Array.from({ length: 500 }, (_, i) =>
  i % 10 === 0 ? line(i).replace("some ordinary", "some CHANGED") : line(i),
).join("\n");
const file500NewAll = Array.from({ length: 500 }, (_, i) =>
  line(i).replace("some ordinary", "some CHANGED"),
).join("\n");

const cases = [
  ["one 500-char line, 3 chars changed", LONG_OLD, LONG_NEW],
  ["500 lines, 50 changed", file500Old, file500New50],
  ["500 lines, all changed", file500Old, file500NewAll],
];

function timeIt(oldStr, newStr, method) {
  // One warm-up, then the median of RUNS.
  computeLineInformation(oldStr, newStr, false, method, 0, [], false);
  const ms = [];
  for (let r = 0; r < RUNS; r++) {
    const t0 = performance.now();
    computeLineInformation(oldStr, newStr, false, method, 0, [], false);
    ms.push(performance.now() - t0);
  }
  ms.sort((a, b) => a - b);
  return ms[Math.floor(ms.length / 2)];
}

console.log(`diff-perf-s845: median of ${RUNS} runs, per compare method (ms)\n`);
console.log("case".padEnd(36), "diffLines".padStart(10), "diffWords".padStart(10), "delta".padStart(10));
for (const [name, a, b] of cases) {
  const lines = timeIt(a, b, "diffLines");
  const words = timeIt(a, b, "diffWords");
  console.log(
    name.padEnd(36),
    lines.toFixed(2).padStart(10),
    words.toFixed(2).padStart(10),
    `${(words - lines).toFixed(2)}`.padStart(10),
  );
}
