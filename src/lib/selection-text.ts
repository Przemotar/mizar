// B76 (owner report 2026-10-06 19:43) - "when I select it, the bullets are not selected and it
// pastes badly, without formatting".
//
// A rendered reply draws its list numbers and bullets with CSS (`list-style-type` on `ul`/`ol` in
// Markdown.tsx), so they are not text: the browser's plain-text copy of a selection carries the
// words of each item and nothing that says "1." or "-". Pasted into the composer, a structured
// answer became a flat run of lines.
//
// B87 (owner report 2026-10-09 09:06, decision the same day) - B76 wrote the selection as Markdown,
// and an address selected inside one list item pasted into a web form as `1. - **`http://…`**`.
// Markdown now comes from the message's own copy button ("MD"); a selection is PLAIN text: no
// `**` / `_` / backticks / `#` / `>` / fences. List numbers and bullets stay, because they are what
// the screen shows - but only when the selection spans more than one block: a selection inside one
// paragraph, item, heading or cell is its words and nothing else.
//
// The s842 rule holds: a copy returns what is on screen (collapsed sections, buttons and
// `user-select: none` decoration are left out). It walks the ORIGINAL nodes the range touches
// rather than a clone, so an item selected from the middle of a list keeps its real number.

import { isCollapsedContainer } from "@/lib/visible-selection";

const BLOCK = new Set([
  "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DETAILS", "DIV", "DL", "DT", "FIGURE",
  "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "LI", "MAIN", "NAV",
  "OL", "P", "PRE", "SECTION", "SUMMARY", "TABLE", "TBODY", "TD", "TH", "THEAD", "TFOOT", "TR", "UL",
]);
const BLOCK_SELECTOR = Array.from(BLOCK, (t) => t.toLowerCase()).join(",");

interface Ctx {
  /** Indentation of the current list level's continuation lines. */
  indent: string;
  /** Inside a list item: blocks join with single line breaks. */
  inItem: boolean;
}

function skipped(el: Element): boolean {
  if (isCollapsedContainer(el)) return true;
  if (el.tagName === "BUTTON" || el.tagName === "SVG" || el.tagName === "svg" || el.tagName === "STYLE") return true;
  if (el.getAttribute("aria-hidden") === "true") return true;
  const style = (el as HTMLElement).style;
  return !!style && style.userSelect === "none";
}

function textOf(node: Node, range: Range): string {
  const whole = node.nodeValue ?? "";
  const start = node === range.startContainer ? range.startOffset : 0;
  const end = node === range.endContainer ? range.endOffset : whole.length;
  return whole.slice(start, end);
}

/** Text drawn with its own line breaks (a `<pre>`, or `white-space: pre*` - his bubble, a paste). */
function keepsWhitespace(node: Node): boolean {
  const parent = node.parentElement;
  if (!parent) return false;
  const keeps = (ws: string) => /^(pre|break-spaces)/.test(ws);
  const computed = parent.ownerDocument.defaultView?.getComputedStyle(parent).whiteSpace ?? "";
  if (keeps(computed)) return true;
  for (let el: Element | null = parent; el; el = el.parentElement) {
    if (el.tagName === "PRE") return true;
    const own = (el as HTMLElement).style?.whiteSpace;
    if (own) return keeps(own);
  }
  return false;
}

/** The raw text of `el` that the range covers - for code, where every character counts. */
function rawText(el: Node, range: Range): string {
  let out = "";
  const walk = (n: Node) => {
    if (!range.intersectsNode(n)) return;
    if (n.nodeType === 3) out += textOf(n, range);
    else if (n.nodeType === 1 && !skipped(n as Element)) n.childNodes.forEach(walk);
  };
  walk(el);
  return out;
}

function serialize(node: Node, range: Range, ctx: Ctx): string {
  if (!range.intersectsNode(node)) return "";
  if (node.nodeType === 3) {
    const t = textOf(node, range);
    return keepsWhitespace(node) ? t : t.replace(/\s+/g, " ");
  }
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  if (skipped(el)) return "";
  const tag = el.tagName;
  const kids = (c: Ctx = ctx) => Array.from(el.childNodes, (n) => serialize(n, range, c)).join("");
  const block = (s: string) => (ctx.inItem ? `\n${s.trim()}\n` : `\n\n${s.trim()}\n\n`);

  if (el.hasAttribute("data-code-block") || tag === "PRE") {
    const body = el.querySelector("[data-code-body]") ?? el;
    const code = rawText(body, range).replace(/\n$/, "");
    if (!code) return "";
    const lines = code.split("\n").join(`\n${ctx.indent}`);
    return ctx.inItem ? `\n${ctx.indent}${lines}\n` : `\n\n${lines}\n\n`;
  }
  switch (tag) {
    case "BR":
      return `\n${ctx.indent}`;
    case "HR":
      return "";
    case "CODE":
      return rawText(el, range);
    case "IMG":
      return el.getAttribute("alt") ?? "";
    case "UL":
    case "OL": {
      const ordered = tag === "OL";
      const first = ordered ? Number(el.getAttribute("start") ?? "1") || 1 : 1;
      const items: string[] = [];
      let n = 0;
      for (const child of Array.from(el.children)) {
        if (child.tagName !== "LI") continue;
        const number = first + n++;
        if (!range.intersectsNode(child)) continue;
        const marker = ordered ? `${number}. ` : "- ";
        const childCtx: Ctx = { indent: ctx.indent + " ".repeat(marker.length), inItem: true };
        const body = Array.from(child.childNodes, (c) => serialize(c, range, childCtx))
          .join("")
          .replace(/\n{2,}/g, "\n")
          .trim();
        if (body) items.push(`${ctx.indent}${marker}${body}`);
      }
      if (items.length === 0) return "";
      return ctx.inItem ? `\n${items.join("\n")}\n` : `\n\n${items.join("\n")}\n\n`;
    }
    case "TR": {
      // Cells split by tabs - a row pasted into a sheet lands in its columns.
      const cells = Array.from(el.children)
        .filter((c) => range.intersectsNode(c))
        .map((c) => Array.from(c.childNodes, (n) => serialize(n, range, ctx)).join("").trim());
      return cells.length === 0 ? "" : `\n${cells.join("\t")}\n`;
    }
    case "TABLE":
      return block(kids().replace(/\n{2,}/g, "\n"));
    default:
      if (BLOCK.has(tag)) {
        const t = kids();
        return t.trim() ? block(t) : "";
      }
      // Inline emphasis, links, spans: their words, no marks.
      return kids();
  }
}

/** B87: the one block the whole selection sits in (a paragraph, item, heading, cell) - or null
 *  when the selection crosses a block boundary. */
function singleBlock(range: Range, root: Node): Element | null {
  const common = range.commonAncestorContainer;
  let el: Element | null = common.nodeType === 1 ? (common as Element) : common.parentElement;
  while (el && root.contains(el) && !BLOCK.has(el.tagName)) el = el.parentElement;
  if (!el || !root.contains(el) || el === root) return null;
  for (const inner of Array.from(el.querySelectorAll(BLOCK_SELECTOR))) {
    if (range.intersectsNode(inner) && !skipped(inner)) return null;
  }
  return el;
}

/**
 * The selection as plain text. Returns null when the range holds no text, or when it lies inside
 * one code block (its own characters are already exactly what was selected).
 */
export function selectionPlainText(range: Range, root: Node): string | null {
  const common = range.commonAncestorContainer;
  const host = common.nodeType === 1 ? (common as Element) : common.parentElement;
  if (host?.closest("pre, [data-code-body]")) return null;
  const ctx: Ctx = { indent: "", inItem: false };
  const one = singleBlock(range, root);
  const raw = one ? Array.from(one.childNodes, (n) => serialize(n, range, ctx)).join("") : serialize(root, range, ctx);
  const out = raw
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+|\s+$/g, "");
  return out.trim() ? (one ? out.trim() : out) : null;
}

/** The selection's HTML without what is not on screen (collapsed sections, buttons, decoration). */
export function visibleSelectionHtml(range: Range): string {
  const box = document.createElement("div");
  box.appendChild(range.cloneContents());
  for (const el of Array.from(box.querySelectorAll("*"))) if (box.contains(el) && skipped(el)) el.remove();
  return box.innerHTML;
}
