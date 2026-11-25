// B327 (Mac scenarios 2026-10-23): a Mac showed "Ctrl+Shift+M", "1 stashed · Ctrl+S" and "Ctrl+S on
// an empty field" for keys it answers as ⌘. A shortcut the chrome names goes through
// `formatShortcut` (src/lib/platform-keys.ts): `Mod` for a key read as ctrlKey || metaKey (⌘ on a
// Mac), `Control` for one read as ctrlKey only (⌃ on a Mac), so each platform reads its own key.
// This gate fails on a "Ctrl+" / "Cmd+" in a string, template or JSX text anywhere in src.
//
// The source is parsed with TypeScript and only those tokens are read: comments are not tokens,
// so a `/*` inside a `//` comment (`// see src/**`) cannot hide code, and a `//` inside a string
// cannot hide the rest of the string (a regex stripper did both - review of B327).

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

const SRC = resolve(__dirname, "..");
const HARD_CODED = /\b(Ctrl|Cmd)\+/;

/** File -> the literal texts allowed in it (exact, as the literal reads), each with its reason. */
const ALLOWED: Record<string, string[]> = {
  // the helper itself spells each platform's form
  "lib/platform-keys.ts": ["Ctrl+B"],
  // already chosen by platform (`i.mac ? "⌃⇧↵" : "Ctrl+Shift+Enter"`)
  "lib/send-menu.ts": ["Ctrl+Shift+Enter"],
  // a console line, not shown in the app
  "lib/app-shell/global-shortcuts.ts": ["[agents] reloaded via Ctrl+Shift+R"],
  // an internal error for the guard that refuses an automatic interrupt, never a label
  "lib/pty-auto-write.ts": ["ptyAutoWrite refused Ctrl+C (reason="],
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === "generated" || entry === "__tests__") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/** Every string literal, template piece and JSX text in the source, as it reads. */
export function displayLiterals(source: string, fileName = "x.tsx"): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, false, fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) out.push(n.text);
    else if (ts.isJsxText(n)) out.push(n.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

export function hardCodedCtrl(source: string, allowed: string[] = [], fileName = "x.tsx"): string[] {
  return displayLiterals(source, fileName).filter((t) => HARD_CODED.test(t) && !allowed.includes(t)).map((t) => t.trim());
}

describe("B327 no hard-coded Ctrl+ in what the app shows", () => {
  it("the scanner sees a title, a label, a template and JSX text, and skips comments", () => {
    expect(hardCodedCtrl('const b = <button title="Close (Ctrl+Shift+P)" />;')).toHaveLength(1);
    expect(hardCodedCtrl("const a = `1 stashed · Ctrl+S`;")).toHaveLength(1);
    expect(hardCodedCtrl("const a = `${n} stashed · Ctrl+S`;")).toHaveLength(1);
    expect(hardCodedCtrl("const s = <span>Ctrl+Enter saves.</span>;")).toHaveLength(1);
    expect(hardCodedCtrl('const p = <p title="Or paste (Cmd+V)" />;')).toHaveLength(1);
    expect(hardCodedCtrl("// Ctrl+S stashes\n/* Ctrl+W closes */\nconst e = <div>{/* Ctrl+K */}</div>;\nconst x = 1; // Ctrl+B")).toEqual([]);
    expect(hardCodedCtrl('const k = formatShortcut("Mod+Shift+M");')).toEqual([]);
  });

  it("a /* inside a line comment hides nothing, and a // inside a string cuts nothing", () => {
    expect(hardCodedCtrl('// see src/**\nconst b = <button title="Ctrl+S" />;\n// and */*.jsonl')).toEqual(["Ctrl+S"]);
    expect(hardCodedCtrl('const s = "a // b Ctrl+S";', [], "x.ts")).toEqual(["a // b Ctrl+S"]);
  });

  it("every Ctrl+ / Cmd+ in src goes through formatShortcut, or is on the list with its reason", () => {
    const found: string[] = [];
    for (const file of walk(SRC)) {
      const rel = relative(SRC, file).split("\\").join("/");
      for (const t of hardCodedCtrl(readFileSync(file, "utf8"), ALLOWED[rel] ?? [], file)) found.push(`${rel}: ${t}`);
    }
    expect(found).toEqual([]);
  });

  it("every allowed literal is still there (a stale entry is removed)", () => {
    const stale = Object.entries(ALLOWED).flatMap(([rel, texts]) => {
      const file = join(SRC, rel);
      const lits = displayLiterals(readFileSync(file, "utf8"), file);
      return texts.filter((t) => !lits.includes(t)).map((t) => `${rel}: ${t}`);
    });
    expect(stale).toEqual([]);
  });
});
