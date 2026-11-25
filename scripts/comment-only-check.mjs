#!/usr/bin/env node
// B159 - proof that a change touched only comments (and whitespace).
//
//   node scripts/comment-only-check.mjs <base> [<head>]   compare <base> with <head> (default: the working tree)
//   node scripts/comment-only-check.mjs --self-test        plant code changes and check they are caught
//
// For every changed .ts / .tsx / .js / .mjs / .rs file it compares the token stream at <base> with
// the one at <head>, comments and whitespace dropped. Any other difference is reported and the exit
// code is 1. A re-wrap by a formatter is whitespace, so it passes; a renamed identifier, a changed
// string or a moved token does not.
//
// - TypeScript / JavaScript: the leaf tokens of the TypeScript parser's tree, so a `//` inside a
//   string, a template or a regex is text and never mistaken for a comment. A JSX comment
//   `{/* ... */}` is dropped as a whole, and JSX text is compared after React's whitespace rule.
// - Rust: a small lexer that knows strings, raw strings `r#"..."#`, byte / C strings, char literals
//   versus lifetimes, nested block comments and `//`, `///`, `//!`. Doc comments are comments here;
//   no crate in this tree turns them into runtime text (no clap derive).
// - Comments that DO something must survive unchanged in every file: `eslint-disable` /
//   `eslint-enable`, `@ts-expect-error`, `@ts-ignore`, `@ts-nocheck`, `@vite-ignore`,
//   `prettier-ignore`, `@vitest-environment`, `#__PURE__`, `SAFETY:` and `@license`.
// - An added, deleted or renamed file, or a changed file of another type, is a failure: such a
//   change is not comment-only by definition.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ts = createRequire(join(ROOT, "package.json"))("typescript");

const DIRECTIVE =
  /eslint-disable|eslint-enable|@ts-expect-error|@ts-ignore|@ts-nocheck|@vite-ignore|prettier-ignore|@vitest-environment|[#@]__PURE__|SAFETY:|@license/;

// ---------- TypeScript / JavaScript ----------

function scriptKind(path) {
  const ext = extname(path);
  if (ext === ".tsx") return ts.ScriptKind.TSX;
  if (ext === ".ts" || ext === ".mts" || ext === ".cts") return ts.ScriptKind.TS;
  if (ext === ".jsx") return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

/** React's rule for JSX text: lines trimmed, blank lines dropped, the rest joined by one space. */
function jsxTextValue(raw) {
  return raw
    .split(/\r?\n/)
    .map((l, i, all) => {
      let s = l;
      if (i > 0) s = s.replace(/^[ \t]+/, "");
      if (i < all.length - 1) s = s.replace(/[ \t]+$/, "");
      return s;
    })
    .filter((l, i, all) => !(all.length > 1 && l === ""))
    .join(" ");
}

/** A node's children without its JSDoc nodes: the parser hangs `/** ... *\/` blocks on the tree. */
function codeChildren(node, sf) {
  return node.getChildren(sf).filter((k) => !(k.kind >= ts.SyntaxKind.FirstJSDocNode && k.kind <= ts.SyntaxKind.LastJSDocNode));
}

function tsTokens(text, path) {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind(path));
  const out = [];
  const visit = (node) => {
    // `{/* a comment */}` in JSX: an expression container with nothing inside.
    if (node.kind === ts.SyntaxKind.JsxExpression && !node.expression) return;
    const kids = codeChildren(node, sf);
    if (kids.length === 0) {
      if (node.kind === ts.SyntaxKind.EndOfFileToken) return;
      const tokText = node.getText(sf);
      if (node.kind === ts.SyntaxKind.JsxText) {
        const v = jsxTextValue(tokText);
        if (v === "") return;
        const prev = out[out.length - 1];
        // two text runs that a dropped comment used to separate read as one text
        if (prev && prev.jsx) {
          prev.t = jsxTextValue(prev.raw + tokText);
          prev.raw += tokText;
          return;
        }
        out.push({ t: v, raw: tokText, jsx: true, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
        return;
      }
      out.push({ t: tokText, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
      return;
    }
    for (const k of kids) visit(k);
  };
  visit(sf);
  const parseErrors = sf.parseDiagnostics?.length ?? 0;
  return { tokens: out.map(({ t, line }) => ({ t, line })), comments: tsComments(text, sf), parseErrors };
}

/** Every comment's text, found through the parser so a `//` inside a literal is never one. */
function tsComments(text, sf) {
  const seen = new Set();
  const out = [];
  const add = (ranges) => {
    for (const r of ranges ?? []) {
      if (seen.has(r.pos)) continue;
      seen.add(r.pos);
      out.push({ text: text.slice(r.pos, r.end), start: r.pos, end: r.end });
    }
  };
  const visit = (node) => {
    add(ts.getLeadingCommentRanges(text, node.getFullStart()));
    add(ts.getTrailingCommentRanges(text, node.getEnd()));
    for (const k of codeChildren(node, sf)) visit(k);
  };
  visit(sf);
  return out;
}

// ---------- Rust ----------

const isIdentStart = (c) => /[\p{L}_]/u.test(c);
const isIdent = (c) => /[\p{L}\p{N}_]/u.test(c);

function rustTokens(text) {
  const s = Array.from(text);
  const tokens = [];
  const comments = [];
  let i = 0;
  let line = 1;
  const n = s.length;
  const push = (t, l) => tokens.push({ t, line: l });
  const adv = (k = 1) => {
    for (let j = 0; j < k && i < n; j++) {
      if (s[i] === "\n") line++;
      i++;
    }
  };
  const readQuoted = (start) => {
    // i points at the opening quote; reads to the matching unescaped quote
    adv();
    while (i < n && s[i] !== '"') {
      if (s[i] === "\\") adv(2);
      else adv();
    }
    adv();
    return s.slice(start, i).join("");
  };
  while (i < n) {
    const c = s[i];
    const l = line;
    if (/\s/u.test(c)) {
      adv();
      continue;
    }
    // comments
    if (c === "/" && s[i + 1] === "/") {
      const start = i;
      while (i < n && s[i] !== "\n") adv();
      comments.push({ text: s.slice(start, i).join(""), start, end: i });
      continue;
    }
    if (c === "/" && s[i + 1] === "*") {
      const start = i;
      let depth = 0;
      do {
        if (s[i] === "/" && s[i + 1] === "*") {
          depth++;
          adv(2);
        } else if (s[i] === "*" && s[i + 1] === "/") {
          depth--;
          adv(2);
        } else adv();
      } while (i < n && depth > 0);
      comments.push({ text: s.slice(start, i).join(""), start, end: i });
      continue;
    }
    // raw strings: r"..", r#".."#, br#"..", cr#".."
    {
      let j = i;
      if ((s[j] === "b" || s[j] === "c") && s[j + 1] === "r") j++;
      if (s[j] === "r" && (s[j + 1] === '"' || s[j + 1] === "#")) {
        let k = j + 1;
        let hashes = 0;
        while (s[k] === "#") {
          hashes++;
          k++;
        }
        if (s[k] === '"') {
          const start = i;
          adv(k - i + 1);
          const close = '"' + "#".repeat(hashes);
          while (i < n && s.slice(i, i + close.length).join("") !== close) adv();
          adv(close.length);
          push(s.slice(start, i).join(""), l);
          continue;
        }
      }
    }
    // byte / C strings and byte chars: b"..", c"..", b'..'
    if ((c === "b" || c === "c") && s[i + 1] === '"') {
      const start = i;
      adv();
      push(readQuoted(start), l);
      continue;
    }
    if (c === '"') {
      push(readQuoted(i), l);
      continue;
    }
    if (c === "b" && s[i + 1] === "'") {
      const start = i;
      adv(2);
      while (i < n && s[i] !== "'") {
        if (s[i] === "\\") adv(2);
        else adv();
      }
      adv();
      push(s.slice(start, i).join(""), l);
      continue;
    }
    // char literal or lifetime / label
    if (c === "'") {
      const start = i;
      if (s[i + 1] === "\\") {
        adv(3);
        while (i < n && s[i] !== "'") adv();
        adv();
        push(s.slice(start, i).join(""), l);
        continue;
      }
      if (s[i + 2] === "'") {
        adv(3);
        push(s.slice(start, i).join(""), l);
        continue;
      }
      adv();
      while (i < n && isIdent(s[i])) adv();
      push(s.slice(start, i).join(""), l);
      continue;
    }
    if (isIdentStart(c) || /[0-9]/.test(c)) {
      const start = i;
      while (i < n && isIdent(s[i])) adv();
      push(s.slice(start, i).join(""), l);
      continue;
    }
    push(c, l);
    adv();
  }
  return { tokens: dropTrailingCommas(tokens), comments, parseErrors: 0 };
}

/**
 * rustfmt adds or drops the trailing comma when it re-wraps a list, so a `,` right before a closing
 * bracket is formatting. Not inside `( )` holding one element: `(a,)` is a tuple, `(a)` is not.
 */
function dropTrailingCommas(tokens) {
  const out = [];
  const stack = []; // per open bracket: how many top-level commas it holds so far
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k].t;
    if (t === "(" || t === "[" || t === "{") stack.push({ commas: 0 });
    else if (t === ",") {
      const top = stack[stack.length - 1];
      if (top) top.commas++;
      const next = tokens[k + 1]?.t;
      if (next === "]" || next === "}" || (next === ")" && top && top.commas > 1)) continue;
    } else if (t === ")" || t === "]" || t === "}") stack.pop();
    out.push(tokens[k]);
  }
  return out;
}

// ---------- comparison ----------

function tokensOf(text, path) {
  return extname(path) === ".rs" ? rustTokens(text) : tsTokens(text, path);
}

const CHECKED = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".rs"]);

/** Returns null when only comments / whitespace differ, else a one-line reason. */
export function compareSources(before, after, path) {
  const a = tokensOf(before, path);
  const b = tokensOf(after, path);
  if (b.parseErrors > a.parseErrors) return `the new text has ${b.parseErrors} parse error(s), the old ${a.parseErrors}`;
  const len = Math.min(a.tokens.length, b.tokens.length);
  for (let k = 0; k < len; k++) {
    if (a.tokens[k].t !== b.tokens[k].t) {
      return `code differs: old line ${a.tokens[k].line} \`${a.tokens[k].t.slice(0, 60)}\` vs new line ${b.tokens[k].line} \`${b.tokens[k].t.slice(0, 60)}\``;
    }
  }
  if (a.tokens.length !== b.tokens.length) return `token count ${a.tokens.length} -> ${b.tokens.length}`;
  const dir = (cs) => cs.map((c) => c.text).filter((c) => DIRECTIVE.test(c)).map((c) => c.replace(/\s+/g, " ").trim()).sort();
  const da = dir(a.comments);
  const db = dir(b.comments);
  if (da.join("\n") !== db.join("\n")) {
    const lost = da.filter((c) => !db.includes(c));
    const added = db.filter((c) => !da.includes(c));
    return `a directive comment changed: lost ${JSON.stringify(lost)} added ${JSON.stringify(added)}`;
  }
  return null;
}

/** Non-blank lines of a source file, split into lines that hold code and lines that are only comment. */
export function lineCounts(text, path) {
  const rust = extname(path) === ".rs";
  const units = rust ? Array.from(text) : text;
  const { comments } = tokensOf(text, path);
  const inComment = new Uint8Array(units.length);
  for (const c of comments) inComment.fill(1, c.start, c.end);
  let code = 0;
  let comment = 0;
  let sawText = false;
  let sawCode = false;
  const endLine = () => {
    if (sawCode) code++;
    else if (sawText) comment++;
    sawText = sawCode = false;
  };
  for (let k = 0; k < units.length; k++) {
    const ch = units[k];
    if (ch === "\n") {
      endLine();
      continue;
    }
    if (/\s/u.test(ch)) continue;
    sawText = true;
    if (!inComment[k]) sawCode = true;
  }
  endLine();
  return { code, comment };
}

function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

function changedFiles(base, head) {
  const args = ["diff", "--name-status", "--no-renames", base];
  if (head) args.push(head);
  const tracked = git(args)
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [status, path] = l.split("\t");
      return { status: status[0], path };
    });
  if (!head) {
    for (const path of git(["ls-files", "--others", "--exclude-standard"]).split("\n").filter(Boolean)) {
      tracked.push({ status: "A", path });
    }
  }
  return tracked;
}

function run(base, head, allow) {
  const files = changedFiles(base, head);
  const problems = [];
  let same = 0;
  for (const { status, path } of files) {
    if (allow.some((a) => path === a || path.startsWith(a.endsWith("/") ? a : a + "/"))) continue;
    if (status !== "M") {
      problems.push(`${path}: ${status === "A" ? "added" : status === "D" ? "deleted" : "status " + status} - not a comment-only change`);
      continue;
    }
    if (!CHECKED.has(extname(path))) {
      problems.push(`${path}: changed, and its type is not one this checker reads`);
      continue;
    }
    const before = git(["show", `${base}:${path}`]);
    const after = head ? git(["show", `${head}:${path}`]) : existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), "utf8") : "";
    const why = compareSources(before, after, path);
    if (why) problems.push(`${path}: ${why}`);
    else same++;
  }
  console.log(`comment-only-check: ${base}..${head ?? "working tree"} - ${files.length} changed file(s), ${same} comment-only`);
  for (const p of problems) console.log(`  ✗ ${p}`);
  if (problems.length) {
    console.log(`✗ ${problems.length} file(s) changed more than comments`);
    return 1;
  }
  console.log("✓ only comments and whitespace changed");
  return 0;
}

function selfTest() {
  const cases = [
    ["comment removed (ts)", "a.ts", "// history\nconst x = 1; // why\n", "const x = 1;\n", true],
    ["jsdoc rewritten (ts)", "a.ts", "/**\n * long story\n * @param x the x\n */\nexport function f(x: number) {}\n", "/** short */\nexport function f(x: number) {}\n", true],
    ["identifier renamed (ts)", "a.ts", "const x = 1;\n", "const y = 1;\n", false],
    ["string edited (ts)", "a.ts", 'const s = "a // b";\n', 'const s = "a // c";\n', false],
    ["template text edited (ts)", "a.ts", "const s = `${a} // keep`;\n", "const s = `${a} // gone`;\n", false],
    ["regex edited (ts)", "a.ts", "const r = /a\\/\\/b/;\n", "const r = /a\\/\\/c/;\n", false],
    ["jsx comment dropped", "a.tsx", "const e = <div>\n  {/* note */}\n  text\n</div>;\n", "const e = <div>\n  text\n</div>;\n", true],
    ["jsx text edited", "a.tsx", "const e = <div>text</div>;\n", "const e = <div>texts</div>;\n", false],
    ["ts-expect-error dropped", "a.ts", "// @ts-expect-error\nconst x: number = 's';\n", "const x: number = 's';\n", false],
    ["comment removed (rs)", "a.rs", "/// doc\nfn a() { /* x /* nested */ */ let s = \"// no\"; }\n", "fn a() { let s = \"// no\"; }\n", true],
    ["raw string edited (rs)", "a.rs", 'let s = r#"a "// b"#;\n', 'let s = r#"a "// c"#;\n', false],
    ["char vs lifetime (rs)", "a.rs", "fn f<'a>(x: &'a str) -> char { '\\'' }\n", "fn f<'a>(x: &'a str) -> char { '\"' }\n", false],
    ["rustfmt re-wrap (rs)", "a.rs", "let v = f(\n    a, // why\n    b,\n);\n", "let v = f(a, b);\n", true],
    ["SAFETY dropped (rs)", "a.rs", "// SAFETY: checked above\nunsafe { f() }\n", "unsafe { f() }\n", false],
  ];
  let ok = true;
  for (const [label, path, before, after, expectSame] of cases) {
    const why = compareSources(before, after, path);
    const pass = expectSame ? why === null : why !== null;
    ok &&= pass;
    console.log(`${pass ? "✓" : "✗"} ${label}${why ? ` (${why})` : ""}`);
  }
  console.log(ok ? "✓ comment-only-check self-test: every planted case judged right" : "✗ comment-only-check self-test failed");
  return ok ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  if (args.includes("--self-test")) process.exit(selfTest());
  if (args[0] === "--count") {
    // `--count <file>...`: code and comment-only lines per file and in total (non-blank lines)
    let code = 0;
    let comment = 0;
    for (const f of args.slice(1)) {
      const r = lineCounts(readFileSync(f, "utf8"), f);
      code += r.code;
      comment += r.comment;
    }
    console.log(JSON.stringify({ files: args.length - 1, code, comment, total: code + comment }));
    process.exit(0);
  }
  const allow = [];
  const pos = [];
  for (let k = 0; k < args.length; k++) {
    if (args[k] === "--allow") allow.push(args[++k]);
    else pos.push(args[k]);
  }
  if (pos.length < 1) {
    console.error("usage: node scripts/comment-only-check.mjs <base> [<head>] [--allow <path>]... | --self-test");
    process.exit(2);
  }
  process.exit(run(pos[0], pos[1] ?? null, allow));
}
