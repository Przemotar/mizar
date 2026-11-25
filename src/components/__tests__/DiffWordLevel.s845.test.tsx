// @vitest-environment jsdom
//
// L16 point 4 (owner, s845 11:03) — a 3-character edit inside a long wrapped line has to be VISIBLE.
//
// His case verbatim: an Edit that turned `- **When**` into `16. **When**` at the start of a ~500-
// character line in his `preferences/ops.md`. The card drew the whole line removed and the whole
// line re-added with no mark anywhere, so the screen said "the same text replaced by the same text".
//
// WHAT IS ASSERTED HERE, AND WHY IT IS NOT THE RENDERED TABLE. `react-diff-viewer-continued`
// computes its rows outside the render pass; in jsdom the `<tbody>` comes back EMPTY (verified on
// this tree, and the reason `DiffViewHunkProps.s836.test.tsx` already asserts props rather than
// rows). So this file asserts the two things that ARE the behaviour: the props the renderer is
// handed, and what the renderer's OWN engine does with them on the owner's line pair. The rendered
// marks are photographed instead — `scripts/l16-shots-s845.mjs` counts the `<ins>`/`<del>` elements
// in real Chromium and prints their text.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
// The package exports only its root, so its engine — the exact module the bundled component runs —
// is reached by path. Importing `diff` directly instead would be testing a re-implementation.
import { computeLineInformation } from "../../../node_modules/react-diff-viewer-continued/lib/esm/src/compute-lines.js";

const seen: Array<Record<string, unknown>> = [];
vi.mock("react-diff-viewer-continued", async (orig) => {
  const actual = await orig<typeof import("react-diff-viewer-continued")>();
  return {
    __esModule: true,
    default: (props: Record<string, unknown>) => {
      seen.push(props);
      return <div data-testid="rdv" />;
    },
    DiffMethod: actual.DiffMethod,
  };
});

import { DiffMethod } from "react-diff-viewer-continued";
import { DiffView, DIFF_COMPARE_METHOD, WRAP_STYLES } from "@/components/claude/tools/DiffView";

// The owner's pair, kept long on purpose: the defect only shows on a line that wraps.
const TAIL =
  " the rule's body carried on for a long time without any line break at all, which is what made" +
  " the whole row light up as removed and re-added in his screenshot and told him nothing about" +
  " which characters had actually moved inside it.";
const OLD = `- **When** a fork is taste rather than mechanics${TAIL}`;
const NEW = `16. **When** a fork is taste rather than mechanics${TAIL}`;

beforeEach(() => {
  seen.length = 0;
});
afterEach(cleanup);

/** Every marked fragment of the first changed line, as the renderer would draw it. */
function marks(method: DiffMethod): { removed: string[]; added: string[] } {
  const info = computeLineInformation(OLD, NEW, false, method, 0, [], false);
  const removed: string[] = [];
  const added: string[] = [];
  for (const row of info.lineInformation) {
    for (const side of [row.left, row.right]) {
      if (!Array.isArray(side?.value)) continue;
      for (const part of side.value) {
        if (part.type === 2 /* DiffType.REMOVED */) removed.push(String(part.value));
        if (part.type === 1 /* DiffType.ADDED */) added.push(String(part.value));
      }
    }
  }
  return { removed, added };
}

describe("intra-line diff highlighting (L16 point 4)", () => {
  it("the renderer is asked for a WORD-level comparison, on both of its two call paths", () => {
    render(<DiffView oldValue={OLD} newValue={NEW} startExpanded />);
    render(
      <DiffView
        oldValue=""
        newValue=""
        hunks={[{ header: "@@ -1 +1 @@", oldStart: 1, newStart: 1, oldText: OLD, newText: NEW }]}
        startExpanded
      />,
    );
    expect(seen).toHaveLength(2);
    for (const props of seen) expect(props.compareMethod).toBe("diffWords");
    expect(DIFF_COMPARE_METHOD).toBe("diffWords");
  });

  it("the changed fragment gets a tint of its own, from this app's tokens", () => {
    expect(WRAP_STYLES.variables.dark.wordAddedBackground).toBe("var(--lc-diff-added-word-bg)");
    expect(WRAP_STYLES.variables.light.wordRemovedBackground).toBe("var(--lc-diff-removed-word-bg)");
  });

  it("THE CASE: only the changed fragment is marked — the old method marked the whole line", () => {
    const words = marks(DiffMethod.WORDS);
    expect(words.removed.join("|")).toContain("-");
    expect(words.added.join("|")).toContain("16.");
    // Nothing that is identical in both versions may carry a mark.
    for (const t of [...words.removed, ...words.added]) {
      expect(t).not.toContain("carried on for a long time");
    }

    // FALSIFIED, not assumed: the method this card replaced marks the entire row.
    const lines = marks(DiffMethod.LINES);
    expect(lines.removed.join("")).toContain("carried on for a long time");
    expect(lines.added.join("")).toContain("carried on for a long time");
  });

  it("the wrapped layout is untouched: the content cell still wraps, the table never scrolls sideways", () => {
    expect(WRAP_STYLES.contentText).toContain("white-space: pre-wrap");
    expect(WRAP_STYLES.diffContainer).toContain("overflow-x: hidden");
    expect(WRAP_STYLES.diffContainer).toContain("table-layout: fixed");
  });
});
