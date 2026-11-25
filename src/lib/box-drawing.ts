// Box-drawing text (U+2500-257F: ┌─┬─┐ │ ├─┼─┤ └─┴─┘) and the font that draws it on a grid.
//
// B105 (owner 2026-10-09): the bundled JetBrains Mono comes in the fontsource subsets (latin,
// cyrillic, greek...), none of which carries the box-drawing block, so ─ │ ┌ fell back to another
// font with another advance: the right edge drifted and, at line-height 1.5, every vertical had
// gaps. Text holding box-drawing characters is set in a system monospace that carries both letters
// and frames at one advance (Cascadia Mono / Consolas on Windows, Menlo on macOS, DejaVu Sans Mono
// on Linux), at the font's own line height so the verticals meet, never wrapped.
//
// B348 (Mac scenarios round 3): the same table typed as a plain message (no code fence) was set in
// the user bubble's proportional font. `splitBoxRuns` finds such tables so the bubble can set them
// the B105 way while the prose around them stays prose.

export const BOX_DRAWING_RE = /[─-╿]/;
export const BOX_FONT = '"Cascadia Mono", Consolas, Menlo, "DejaVu Sans Mono", "Liberation Mono", monospace';

/** A fence line opens or closes a code block (the same fences `withHardBreaks` honours). */
const FENCE_RE = /^\s*(```|~~~|\$\$\s*$)/;
/** ```x``` on one line opens and closes itself: it toggles nothing. */
const ONE_LINE_FENCE_RE = /^\s*(```|~~~).*\S.*\1\s*$/;
/** A quoted line belongs to its blockquote: Markdown draws it, with the quote. */
const QUOTE_RE = /^\s*>/;
/** A table row or a tree line starts with a frame; prose with a `──` dash inside does not. */
const BOX_START_RE = /^\s*[─-╿]/;

/** A tree's first branch line: the line above it is the tree's root. */
const TREE_BRANCH_RE = /^\s*[├└]/;
/** ...and the root is one name (`src/`, `.`), not a lead-in sentence like `layout:`. */
const TREE_ROOT_RE = /^\s*\S+(?<!:)\s*$/;

/** A run shorter than this is not a table: a stray `─` used as a dash in one line stays prose. */
const MIN_BOX_LINES = 2;

export type BoxSegment = { kind: "text" | "box"; text: string };

/**
 * Splits a message into prose and box-drawn tables: a box segment is a run of at least two
 * consecutive lines that each hold a box-drawing character, at least one of which starts with one
 * (a table row, a tree line - not a sentence with a `──` dash, not inline code), outside any code
 * fence (a fenced block is already drawn by CodeBlock, which applies B105 itself) and outside a
 * blockquote. Joining the segments' text with "\n" gives the message back unchanged.
 */
export function splitBoxRuns(text: string): BoxSegment[] {
  const lines = text.split("\n");
  const isBox: boolean[] = [];
  const prose: boolean[] = [];
  let inFence = false;
  for (const line of lines) {
    if (FENCE_RE.test(line)) {
      if (!ONE_LINE_FENCE_RE.test(line)) inFence = !inFence;
      isBox.push(false);
      prose.push(false);
      continue;
    }
    isBox.push(!inFence && !QUOTE_RE.test(line) && BOX_DRAWING_RE.test(line));
    prose.push(!inFence && !QUOTE_RE.test(line));
  }
  // B349 (c): a tree's root line (`src/` above `├── a`) holds no frame, yet it belongs to the tree.
  for (let i = 1; i < lines.length; i++) {
    if (isBox[i] && !isBox[i - 1] && TREE_BRANCH_RE.test(lines[i]) && prose[i - 1] && TREE_ROOT_RE.test(lines[i - 1])) {
      isBox[i - 1] = true;
    }
  }
  const out: BoxSegment[] = [];
  const push = (kind: BoxSegment["kind"], chunk: string[]) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += "\n" + chunk.join("\n");
    else out.push({ kind, text: chunk.join("\n") });
  };
  for (let i = 0; i < lines.length; ) {
    let j = i;
    while (j < lines.length && isBox[j] === isBox[i]) j++;
    const run = lines.slice(i, j);
    const kind = isBox[i] && run.length >= MIN_BOX_LINES && run.some((l) => BOX_START_RE.test(l)) ? "box" : "text";
    push(kind, run);
    i = j;
  }
  return out;
}
