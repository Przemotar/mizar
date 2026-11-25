// B515 (report 2026-11-12-2258): a message he typed with several numbered lists, separated by lines
// that are not blank, is ONE list to CommonMark (the plain lines are lazy continuations, and only
// the first item's number counts), so the bubble read 14, 15 ... 28 where he had typed 1-6 twice.
// Claude Code shows the maintainer's words as typed. This remark plugin gives every ordered item the number
// written in front of it (`<li value>`), so typed text keeps its own numbering.

interface MdNode {
  type: string;
  ordered?: boolean | null;
  children?: MdNode[];
  position?: { start: { offset?: number } };
  data?: { hProperties?: Record<string, unknown> };
}

const ITEM_NUMBER = /^[ \t]*(\d{1,9})[.)]/;

/** The number typed at the start of an ordered list item, or null. */
export function typedItemNumber(source: string, offset: number | undefined): number | null {
  if (offset === undefined) return null;
  const m = ITEM_NUMBER.exec(source.slice(offset, offset + 16));
  return m ? Number(m[1]) : null;
}

function walk(node: MdNode, source: string): void {
  if (node.type === "list" && node.ordered) {
    for (const item of node.children ?? []) {
      const n = typedItemNumber(source, item.position?.start.offset);
      if (n !== null) {
        item.data = item.data ?? {};
        item.data.hProperties = { ...item.data.hProperties, value: n };
      }
    }
  }
  for (const child of node.children ?? []) walk(child, source);
}

export function remarkTypedNumbers() {
  return (tree: MdNode, file: { toString(): string }) => walk(tree, String(file));
}
