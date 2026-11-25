// B520 (render corpus vs Claude Code 2.1.326): a numbered list nested under a list item that does
// not start at 1 (`2. second` then `   2. nested`) is, by CommonMark, no list at all - a list that
// interrupts a paragraph must start at 1 - so the pane glued "second 2. nested 3. nested" into one
// line, while Claude Code draws the nested list. A blank line before such a list makes it one; the
// outer list turns loose, which the pane draws the same (its paragraphs have no margin).

const FENCE_RE = /^\s*(```|~~~)/;
const ITEM_RE = /^(\s*)(?:[-*+]|\d+[.)])\s/;
const NESTED_ORDERED_RE = /^(\s+)(\d+)[.)]\s/;

export function nestedListStarts(text: string): string {
  if (!/\n\s+\d+[.)]\s/.test(text)) return text; // the common case costs one test
  const lines = text.split("\n");
  const out: string[] = [];
  let inFence = false;
  lines.forEach((line, i) => {
    if (FENCE_RE.test(line)) inFence = !inFence;
    const nested = inFence ? null : line.match(NESTED_ORDERED_RE);
    const prev = lines[i - 1];
    const parent = prev?.match(ITEM_RE);
    if (nested && Number(nested[2]) !== 1 && parent && parent[1]!.length < nested[1]!.length) out.push("");
    out.push(line);
  });
  return out.join("\n");
}
