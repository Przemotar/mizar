// @vitest-environment jsdom
//
// B520 (the maintainer's ask, report 2026-11-12-2258: proper tests that things and their formatting show as they
// should). The rendering corpus (tests/fixtures/render-corpus.md: typed list numbers, nested lists,
// task lists, tables, code, quotes, hard breaks, box tables, long and wide text) goes through the
// pane's finished-reply path (AssistantTextMessage: withHardBreaks + Markdown) and is compared, row
// by row, with what Claude Code itself draws for the same reply on --resume
// (tests/fixtures/pty-screens/render-corpus-cc<v>-100.dump.txt, scripts/render-corpus-probe.mjs).
// A new Claude Code that draws differently: re-run the probe and add the dump; this test reads the
// newest one.
//
// Where the pane differs ON PURPOSE (a web pane, not a terminal), the section is listed in BY_DESIGN
// with the reason, so a difference is never silent.

import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { Markdown } from "@/components/claude/Markdown";
import { withHardBreaks } from "@/lib/hard-breaks";

afterEach(cleanup);

const CORPUS = readFileSync("tests/fixtures/render-corpus.md", "utf8");
const SCREENS = "tests/fixtures/pty-screens";
const DUMP = readdirSync(SCREENS)
  .filter((f) => /^render-corpus-cc[\d.]+-100\.dump\.txt$/.test(f))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  .at(-1)!;

const BY_DESIGN: Record<string, string> = {
  R05: "a table is an HTML table (cells checked below), not box characters",
  R06: "a too-wide table stays a table that wraps; Claude Code turns it into key: value lines",
  R07: "a long code line scrolls (T1859) instead of wrapping",
  R11: "a long URL or word wraps at the pane's width, not at 100 columns",
  R13: "a link shows its text (the URL on hover) and --- is a rule; Claude Code prints both raw",
};

/** Emoji modifiers and variation selectors: the terminal capture drops them. */
const norm = (s: string) => s.replace(/\uFE0F|[\u{1F3FB}-\u{1F3FF}]/gu, "").replace(/\s+/g, " ").trim();

/** Claude Code's rows per section, its list markers and quote bars removed. */
function ccSections(): Map<string, string[]> {
  const body = readFileSync(`${SCREENS}/${DUMP}`, "utf8").split("\n---\n")[1]!;
  const out = new Map<string, string[]>();
  let key = "";
  for (const raw of body.split("\n")) {
    const line = raw.replace(/^[●❯]/, " ").replace(/^\s*(▎\s?)*/, "").replace(/^(\d+\.|[a-z]\.|-)\s/, "");
    const head = /^(R\d\d) /.exec(line);
    if (head && raw.startsWith(raw.startsWith("●") ? "●" : "  R")) key = head[1]!;
    if (!key || !norm(line)) continue;
    if (!out.has(key)) out.set(key, []);
    out.get(key)!.push(norm(line));
  }
  return out;
}

const BLOCKS = new Set(["P", "LI", "H1", "H2", "H3", "H4", "BLOCKQUOTE", "PRE", "TR", "UL", "OL", "DIV", "TABLE", "HR"]);

/** The pane's rows per section: a block element or a <br> starts a row, a checkbox reads [x] / [ ]. */
function paneSections(root: HTMLElement): Map<string, string[]> {
  const rows: string[] = [];
  let cur = "";
  const flush = () => {
    if (norm(cur)) rows.push(norm(cur));
    cur = "";
  };
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) cur += n.textContent;
    else if (n instanceof HTMLElement) {
      if (n.tagName === "BUTTON") return; // the code block's Copy
      if (n.tagName === "BR") return flush();
      if (n instanceof HTMLInputElement && n.type === "checkbox") cur += n.checked ? "[x] " : "[ ] ";
      const block = BLOCKS.has(n.tagName);
      if (block) flush();
      n.childNodes.forEach(walk);
      if (block) flush();
    }
  };
  walk(root);
  flush();
  const out = new Map<string, string[]>();
  let key = "";
  for (const r of rows) {
    const head = /^(R\d\d) /.exec(r);
    if (head) key = head[1]!;
    if (!out.has(key)) out.set(key, []);
    out.get(key)!.push(r);
  }
  return out;
}

describe(`B520 the render corpus against Claude Code (${DUMP})`, () => {
  const corpus = () => render(<Markdown>{withHardBreaks(CORPUS)}</Markdown>).container;
  const cc = ccSections();

  it("every section of the corpus is in both", () => {
    const keys = [...CORPUS.matchAll(/^## (R\d\d)/gm)].map((m) => m[1]);
    expect([...cc.keys()]).toEqual(keys);
    expect([...paneSections(corpus()).keys()]).toEqual(keys);
  });

  it("each section reads row for row as Claude Code draws it (the by-design differences aside)", () => {
    const pane = paneSections(corpus());
    for (const [key, rows] of cc) {
      if (BY_DESIGN[key]) continue;
      expect({ key, rows: pane.get(key) }).toEqual({ key, rows });
    }
  });

  it("list numbers: Claude Code counts from the first number, a nested list keeps its start", () => {
    const ccRows = readFileSync(`${SCREENS}/${DUMP}`, "utf8");
    expect(ccRows).toMatch(/^ {2}3\. starts at three\n {2}4\. four\n {2}5\. typed seven after four/m);
    expect(ccRows).toMatch(/^ {5}b\. nested starts at two$/m);
    const lists = [...corpus().querySelectorAll("ol")];
    const startOf = (text: string) => lists.find((ol) => ol.querySelector("li")?.textContent?.startsWith(text))?.getAttribute("start");
    expect(startOf("starts at three")).toBe("3");
    expect(startOf("nested starts at two")).toBe("2");
  });

  it("a table keeps every cell Claude Code shows", () => {
    const ccCells = cc.get("R05")!.filter((r) => r.startsWith("│")).map((r) => r.split("│").map(norm).filter(Boolean));
    const table = corpus().querySelector("table")!;
    const paneCells = [...table.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => norm(c.textContent ?? "")).filter(Boolean));
    expect(paneCells).toEqual(ccCells);
  });

  it("text that is not Latin-1 is kept as written (Polish letters built at run time: the scan forbids them in source)", () => {
    const pl = String.fromCodePoint(0x105, 0x107, 0x119, 0x142, 0x144, 0xf3, 0x15b, 0x17a, 0x17c, 0x141);
    const { container: c } = render(<Markdown>{withHardBreaks(`${pl} one\n${pl} two`)}</Markdown>);
    expect(c.innerHTML).toContain(`${pl} one<br>`);
    expect(c.textContent).toContain(`${pl} two`);
  });
});
