// T1746 item 4 (s832) — the UI is English only (owner rule s829).
//
// The user found "POWIADOMIENIE ▼ POKAŻ (6.9 KB · ~2.0K TOK)" on a task-notification row while
// every other control was English. The card's instruction was to fix the FAMILY, not the one row,
// so this is a GATE rather than a one-off edit: any Polish word that reaches a display string
// fails the suite.
//
// Scope note: this checks STRING LITERALS that can render — the finest-grained of the two language
// gates. The coarse one, `scripts/identity-check.mjs` (s839), refuses Polish ANYWHERE in the
// published tree, comments included; this one survives because it can tell a rendered string from a
// regex that merely matches Polish input, which a grep cannot.
//
// The planted positives below are deliberately Polish: a Polish detector whose negative control is
// not Polish proves nothing. identity-check exempts this file by name for that reason.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const SRC = resolve(__dirname, "..");
const POLISH = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/;

/** Files whose Polish strings are NOT UI text, with the reason each is exempt. */
const EXEMPT = new Set<string>([
  // s839: the command palette's Polish search aliases moved out of the source into
  // `lib/command-aliases.ts` + localStorage, so nothing in `src/` is exempt any more.
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === "generated") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Strip comments and JSX comment blocks, then return the string literals that remain.
 * Deliberately simple: it over-collects rather than under-collects, because a missed Polish UI
 * string is the failure this gate exists to catch.
 */
function displayStringLiterals(source: string): string[] {
  const withoutComments = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\/\/.*$/gm, "");
  const literals: string[] = [];
  const re = /"([^"\\\n]*(?:\\.[^"\\\n]*)*)"|'([^'\\\n]*(?:\\.[^'\\\n]*)*)'|`([^`\\]*(?:\\.[^`\\]*)*)`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(withoutComments)) !== null) {
    literals.push(m[1] ?? m[2] ?? m[3] ?? "");
  }
  return literals;
}

/**
 * T1746, second pass (s832): the literal scanner above has a BLIND SPOT, and it was not theoretical
 * — "Wyjście za duże … pełne w pliku" shipped through it on the tool-output row, which is a
 * sibling of the very row the user photographed. JSX TEXT is not a string literal: `<span>Odrzuć</span>`
 * carries no quotes at all, so nothing in the first gate could ever see it.
 *
 * This strips comments, then string literals, then regex literals (a pattern that MATCHES Polish
 * user input is an input affordance, not UI text - a keyword list matching the maintainer's words is the case),
 * and reports what Polish is left. What is left can only be text between JSX tags.
 */
export function displayJsxText(source: string): string[] {
  const withoutComments = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\/\/.*$/gm, "");
  const withoutStrings = withoutComments
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/`(?:[^`\\]|\\.)*`/g, "``");
  const withoutRegex = withoutStrings.replace(
    /(?<=[=(,:|&!?[]\s*)\/(?:[^/\n\\]|\\.)+\/[gimsuy]*/g,
    "/RE/",
  );
  return withoutRegex
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => POLISH.test(line));
}

describe("UI language gate (T1746 item 4)", () => {
  it("has no Polish text in any string a user can see", () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const rel = file.slice(SRC.length + 1).replace(/\\/g, "/");
      if (EXEMPT.has(rel)) continue;
      if (/__tests__|\.test\.tsx?$/.test(rel)) continue;
      for (const lit of displayStringLiterals(readFileSync(file, "utf8"))) {
        if (POLISH.test(lit)) offenders.push(`${rel}: ${JSON.stringify(lit.slice(0, 80))}`);
      }
    }
    expect(offenders, `Polish UI strings found:\n${offenders.join("\n")}`).toEqual([]);
  });

  it("has no Polish text drawn BETWEEN JSX tags either", () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const rel = file.slice(SRC.length + 1).replace(/\\/g, "/");
      if (EXEMPT.has(rel)) continue;
      if (/__tests__|\.test\.tsx?$/.test(rel)) continue;
      for (const line of displayJsxText(readFileSync(file, "utf8"))) {
        offenders.push(`${rel}: ${JSON.stringify(line.slice(0, 80))}`);
      }
    }
    expect(offenders, `Polish JSX text found:\n${offenders.join("\n")}`).toEqual([]);
  });

  it("the JSX scanner fires — a planted Polish tag body is caught", () => {
    expect(displayJsxText("<span>Odrzuć</span>")).toEqual(["<span>Odrzuć</span>"]);
  });

  it("the JSX scanner stays silent on a regex that MATCHES Polish input", () => {
    // A regex testing the operator's own words against Polish keywords is an input affordance,
    // exactly like the command palette's search aliases.
    expect(displayJsxText('if (/\\b(bug|nie działa)\\b/i.test(text)) {}')).toEqual([]);
  });

  it("actually fires — a planted Polish string is caught", () => {
    // Instrument honesty: a gate nobody has seen fail is not known to work.
    const planted = 'const label = "Pokaż całość";';
    const found = displayStringLiterals(planted).filter((l) => POLISH.test(l));
    expect(found).toEqual(["Pokaż całość"]);
  });

  it("stays silent on a Polish COMMENT, which is not UI text", () => {
    const commented = '// to jest komentarz po polsku\nconst label = "Show all";';
    expect(displayStringLiterals(commented).filter((l) => POLISH.test(l))).toEqual([]);
  });
});
