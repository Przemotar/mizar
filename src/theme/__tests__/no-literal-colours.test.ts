// B191 (owner 2026-10-14: "I want colours changeable in one place later, so if I don't like the dark
// shades I can keep tweaking without touching many places"): every colour role lives in
// src/theme/tokens.css. This test refuses a literal colour (hex, rgb(a), hsl(a), oklch) anywhere
// else under src/, naming the file and line, so the one place stays the one place.
//
// FAILS BEFORE: ~50 literals in component CSS and ~80 in TS/TSX inline styles.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SRC = join(__dirname, "..", "..");

/** Files that keep literal colours on purpose; each carries a one-line "B191 exception" comment. */
const EXCEPT_FILES: Record<string, string> = {
  "theme/tokens.css": "the token file itself",
  "lib/project-prefs.ts": "project identity colours",
  "lib/agent-initials.ts": "ink computed against a project identity colour",
  "lib/taskbar-apply.ts": "a canvas fill for the OS taskbar overlay (no CSS tokens there)",
  "components/terminal/RawTerminal.tsx": "the terminal palette (xterm takes hex)",
};

/** Lines that keep a literal on purpose, wherever they are. */
const EXCEPT_LINES: { re: RegExp; why: string }[] = [
  { re: /^\s*\.agent-color-[\w-]+\s*\{/, why: "agent identity colours (styles.css)" },
  { re: /mask-image\s*:/, why: "a mask is alpha, not a colour role" },
];

const LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/;

/** Blanks comments but keeps every newline, so line numbers stay true. */
function stripComments(text: string, css: boolean): string {
  const keepLines = (m: string) => m.replace(/[^\n]/g, " ");
  let out = text.replace(/\/\*[\s\S]*?\*\//g, keepLines);
  if (!css) out = out.replace(/(^|[^:\\])\/\/[^\n]*/g, (m, pre: string) => pre + keepLines(m.slice(pre.length)));
  return out;
}

/** The literal colours of one file's text, as "line: text". */
function literalColours(text: string, css: boolean): string[] {
  const lines = stripComments(text, css).split("\n");
  const hits: string[] = [];
  lines.forEach((line, i) => {
    if (!LITERAL.test(line)) return;
    if (EXCEPT_LINES.some((e) => e.re.test(line))) return;
    hits.push(`${i + 1}: ${line.trim().slice(0, 140)}`);
  });
  return hits;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "__tests__" || name === "node_modules") continue;
      walk(p, out);
    } else if (/\.(css|tsx?)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) && !name.endsWith(".d.ts")) {
      out.push(p);
    }
  }
  return out;
}

describe("B191: every colour is a token", () => {
  it("no literal colour outside src/theme/tokens.css (and the listed exceptions)", () => {
    const files = walk(SRC);
    expect(files.length).toBeGreaterThan(100);
    const offenders: string[] = [];
    for (const f of files) {
      const rel = relative(SRC, f).split(sep).join("/");
      if (rel in EXCEPT_FILES) continue;
      for (const hit of literalColours(readFileSync(f, "utf8"), f.endsWith(".css"))) {
        offenders.push(`src/${rel}:${hit}`);
      }
    }
    expect(
      offenders,
      "a literal colour outside src/theme/tokens.css - add a role token there and read it with var(--role)",
    ).toEqual([]);
  });

  it("each listed exception still says why, in the file itself", () => {
    for (const rel of Object.keys(EXCEPT_FILES)) {
      if (rel === "theme/tokens.css") continue;
      expect(readFileSync(join(SRC, rel), "utf8"), rel).toMatch(/B191 exception/);
    }
  });

  it("the detector catches what it claims to (planted literals) and ignores comments", () => {
    expect(literalColours('const a = { color: "#16a34a" };', false)).toHaveLength(1);
    expect(literalColours('const a = "0 8px 24px rgba(0,0,0,.35)";', false)).toHaveLength(1);
    expect(literalColours(".x { color: oklch(0.7 0.1 75); }", true)).toHaveLength(1);
    expect(literalColours(".x { color: hsl(0, 70%, 55%); }", true)).toHaveLength(1);
    expect(literalColours(".x {\n  background: #fff;\n}", true)).toEqual(["2: background: #fff;"]);
    expect(literalColours("/* was #b45309 */\n.x { color: var(--accent); }", true)).toEqual([]);
    expect(literalColours('// was rgb(40,44,52)\nconst u = "https://example.com/x"; const c = "#abc";', false)).toHaveLength(1);
    expect(literalColours('const a = { color: "var(--fg-muted)" };', false)).toEqual([]);
  });

  it("tokens.css is imported once, first, by styles.css, and holds both themes", () => {
    const styles = readFileSync(join(SRC, "styles.css"), "utf8");
    expect(styles.match(/@import "\.\/theme\/tokens\.css"/g)).toHaveLength(1);
    expect(styles.indexOf('@import "./theme/tokens.css"')).toBeLessThan(styles.indexOf("@theme"));
    const tokens = readFileSync(join(SRC, "theme", "tokens.css"), "utf8");
    expect(tokens).toMatch(/html\.dark,\s*\n\.dark \{/);
    expect(tokens).toMatch(/html:not\(\.dark\),\s*\n:root:not\(\.dark\) \{/);
  });
});
