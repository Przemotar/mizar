// s842 obs 24 — "why did copying that message copy so much?"
//
// A user selected a fragment of one assistant message, pressed Cmd+C, pasted into the composer,
// and got the whole previous answer. Nothing in the copy path was doing that; the DOM was.
//
// MEASURED in `styles.css`: a collapsed section is `.lc-collapse { grid-template-rows: 0fr;
// opacity: 0 }` over `.lc-collapse-inner { overflow: hidden }`. That is a zero-HEIGHT box, not a
// removed one — `display: none` would drop the text from the document, `0fr` keeps every character
// in it. And the pane is full of those: intermediate prose collapses by default
// (`messageStyleStore.collapseIntermediate` starts `true`), so do thinking blocks, action groups
// and the fold rows of older turns. `Selection.toString()` walks text NODES, not pixels, so a
// selection whose two visible endpoints have any collapsed block between them copies that block
// too — invisibly, and at whatever length it happens to be.
//
// The rule this restores: a copy returns what is ON SCREEN. The test is structural rather than
// geometric (`.lc-collapse` without `is-open`), because the alternative — `getClientRects()` — is
// layout, and layout is exactly what jsdom does not have, so a geometric rule could only ever be
// asserted by the bug reappearing.

/** A collapsed container: present in the document, zero height, not on screen. */
export function isCollapsedContainer(el: Element): boolean {
  return el.classList.contains("lc-collapse") && !el.classList.contains("is-open");
}

/**
 * The text of `range`, with every collapsed subtree left out.
 *
 * Returns `null` when nothing was dropped — the caller then leaves the browser's own copy alone,
 * so an ordinary selection keeps the platform's exact behaviour (line breaks, list markers and
 * all) and only a selection that would have smuggled hidden text is rewritten.
 */
export function visibleSelectionText(range: Range, root: Node): string | null {
  const doc = root.ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root, 0x04 /* NodeFilter.SHOW_TEXT */);
  let kept = "";
  let dropped = 0;
  let node = walker.nextNode();
  while (node) {
    if (range.intersectsNode(node)) {
      const text = sliceWithinRange(range, node);
      if (text) {
        if (isInsideCollapsed(node, root)) dropped += text.length;
        else kept += text;
      }
    }
    node = walker.nextNode();
  }
  if (!dropped) return null;
  return kept.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** The part of `node`'s text that the range actually covers (a partial node at either end). */
function sliceWithinRange(range: Range, node: Node): string {
  const whole = node.nodeValue ?? "";
  if (!whole) return "";
  const start = node === range.startContainer ? range.startOffset : 0;
  const end = node === range.endContainer ? range.endOffset : whole.length;
  return whole.slice(start, end);
}

function isInsideCollapsed(node: Node, root: Node): boolean {
  let el: Element | null =
    node.nodeType === 1 ? (node as Element) : (node.parentElement ?? null);
  while (el && el !== root) {
    if (isCollapsedContainer(el)) return true;
    el = el.parentElement;
  }
  return false;
}
