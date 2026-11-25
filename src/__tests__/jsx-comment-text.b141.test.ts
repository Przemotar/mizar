// B141 (owner report 2026-10-13): a `// ...` comment written between JSX tags is not a comment, it
// is text, and the left panel drew three lines of it above the recent sessions. Nothing else
// looks at JSX text for this, so every .tsx under src/ is parsed and its text nodes are checked.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : tsxFiles(p);
    return p.endsWith(".tsx") ? [p] : [];
  });
}

function commentLikeText(file: string): string[] {
  const sf = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const hits: string[] = [];
  const visit = (n: ts.Node) => {
    if (
      n.kind === ts.SyntaxKind.JsxText &&
      /(^|\s)\/\/\s|\/\*/.test(n.getText())
    ) {
      const line = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      hits.push(`${file}:${line}: ${n.getText().trim().slice(0, 80)}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return hits;
}

describe("B141 no code comment is rendered as JSX text", () => {
  it("finds the leak in a sample", () => {
    const sf = ts.createSourceFile(
      "x.tsx",
      "const a = <div>\n  // note\n  <span/></div>;",
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    let found = false;
    const visit = (n: ts.Node) => {
      if (n.kind === ts.SyntaxKind.JsxText && n.getText().includes("// note"))
        found = true;
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(found).toBe(true);
  });

  it("holds for every component under src/", () => {
    expect(tsxFiles("src").flatMap(commentLikeText)).toEqual([]);
  });
});
