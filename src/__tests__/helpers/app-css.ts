// B654: the app's style sheets as one text, in the order main.tsx imports them, so a test of a rule
// holds wherever the rule lives (a family moved to its owning sheet keeps its tests green). A test
// about a sheet itself (what it imports, which file a block is in) still reads that file by name.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(__dirname, "..", "..");
let cached: string | null = null;

/** The sheets main.tsx imports from src, in its order. */
export function appSheets(): string[] {
  const main = readFileSync(join(SRC, "main.tsx"), "utf8");
  return [...main.matchAll(/^import "\.\/([\w/.-]+\.css)";/gm)].map((m) => m[1]!);
}

/** Every app sheet's text, joined in cascade order, line endings as LF. */
export function appCss(): string {
  cached ??= appSheets()
    .map((f) => readFileSync(join(SRC, f), "utf8"))
    .join("\n")
    .split(String.fromCharCode(13))
    .join("");
  return cached;
}
