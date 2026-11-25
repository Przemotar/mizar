// B591 (owner report 2026-11-20): a paragraph he typed after a blank line, starting with four
// spaces, became a code block in his bubble - CommonMark's indented code. Claude Code shows his
// prompt as typed text. The parser stays as it is (turning its `codeIndented` construct off also
// lets a 4-space line start a heading, list, quote, fence or table - review of c45b4020); after
// the parse, a code block that came from indentation turns back into a paragraph of its text: its
// line breaks kept, its leading spaces kept as non-breaking spaces. Fenced code stays code.

interface MdNode {
  type: string;
  value?: string;
  lang?: string | null;
  children?: MdNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

const FENCE_START = /^[ \t]*(```|~~~)/;

/** Did this `code` node come from indentation (not a fence)? */
function isIndentedCode(node: MdNode, source: string): boolean {
  if (node.type !== "code" || node.lang) return false;
  const offset = node.position?.start.offset;
  if (offset === undefined) return false;
  // The node starts after its container's marks (a quote's `>`, a list item's indent); a fenced
  // one starts at its fence, at most three spaces in.
  return !FENCE_START.test(source.slice(offset, offset + 8));
}

/** An odd run of backslashes at the end: the hard break the bubble adds (lib/hard-breaks). */
const TRAILING_BREAK = /(?:^|[^\\])(?:\\\\)*\\$/;

/** The paragraph of an indented block: each line on its own row, its indent as typed (the 4
 *  columns the block took plus what the value kept). */
export function paragraphOfIndentedCode(node: MdNode): MdNode {
  const lines = (node.value ?? "").split("\n");
  const children: MdNode[] = [];
  lines.forEach((raw, i) => {
    const last = i === lines.length - 1;
    // A hard break before the next row is the row break below, never a printed backslash.
    const line = !last && TRAILING_BREAK.test(raw) ? raw.slice(0, -1) : raw;
    const lead = /^[ \t]*/.exec(line)![0].replace(/\t/g, "    ").length;
    children.push({ type: "text", value: " ".repeat(4 + lead) + line.trimStart() });
    if (!last) children.push({ type: "break" });
  });
  return { type: "paragraph", children, position: node.position };
}

function walk(node: MdNode, source: string): void {
  const kids = node.children;
  if (!kids) return;
  for (let i = 0; i < kids.length; i++) {
    if (isIndentedCode(kids[i], source)) kids[i] = paragraphOfIndentedCode(kids[i]);
    else walk(kids[i], source);
  }
}

export function remarkNoIndentedCode() {
  return (tree: MdNode, file: { toString(): string }) => walk(tree, String(file));
}
