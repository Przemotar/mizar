// @vitest-environment jsdom
//
// s836 point L - what the ONE renderer is actually told, per hunk.
//
// The rows themselves are computed inside react-diff-viewer's worker, which jsdom does not run, so
// asserting on rendered line numbers would be asserting on an empty table. These props ARE the
// behaviour: one viewer per hunk, numbered from the hunk's own `@@` start, line numbers on, and
// the wrap rules attached to every one of them.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";

const seen: Array<Record<string, unknown>> = [];
vi.mock("react-diff-viewer-continued", () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    seen.push(props);
    return <div data-testid="rdv" />;
  },
  DiffMethod: { LINES: "diffLines", WORDS: "diffWords" },
}));

import { DiffView } from "@/components/claude/tools/DiffView";
import { parseUnifiedDiff } from "@/lib/unified-diff";

const GIT_DIFF = `--- a/b.txt
+++ b/b.txt
@@ -1,3 +1,3 @@
 alpha
-beta
+GAMMA
@@ -20,2 +20,2 @@
-old tail
+new tail
`;

beforeEach(() => {
  seen.length = 0;
});
afterEach(cleanup);

describe("hunk mode", () => {
  it("one viewer per hunk, each offset to the hunk's own first line", () => {
    render(<DiffView startExpanded hunks={parseUnifiedDiff(GIT_DIFF)[0]!.hunks} oldValue="" newValue="" />);
    expect(seen).toHaveLength(2);
    expect(seen[0]!.linesOffset).toBe(0); // hunk starts at line 1
    expect(seen[1]!.linesOffset).toBe(19); // hunk starts at line 20
    expect(seen[0]!.oldValue).toBe("alpha\nbeta");
    expect(seen[0]!.newValue).toBe("alpha\nGAMMA");
    expect(seen[1]!.oldValue).toBe("old tail");
  });

  it("the gutter stays on and the hunk is shown whole (it is already the trimmed part)", () => {
    render(<DiffView startExpanded hunks={parseUnifiedDiff(GIT_DIFF)[0]!.hunks} oldValue="" newValue="" />);
    for (const props of seen) {
      expect(props.hideLineNumbers).toBe(false);
      expect(props.showDiffOnly).toBe(false);
      expect(props.splitView).toBe(false);
    }
  });

  it("the wrap rules ride on every viewer, in both modes", () => {
    render(<DiffView startExpanded hunks={parseUnifiedDiff(GIT_DIFF)[0]!.hunks} oldValue="" newValue="" />);
    const hunkStyles = seen.map((p) => (p.styles as { contentText?: string }).contentText);
    for (const css of hunkStyles) {
      expect(css).toContain("pre-wrap !important");
      expect(css).toContain("overflow-wrap: anywhere !important");
    }
    cleanup();
    seen.length = 0;
    render(<DiffView startExpanded oldValue="a" newValue="b" />);
    expect(seen).toHaveLength(1);
    expect((seen[0]!.styles as { contentText?: string }).contentText).toContain("pre-wrap !important");
  });

  it("without hunks it is the whole-file pair, unchanged from before", () => {
    render(<DiffView startExpanded oldValue="a\nb" newValue="a\nc" />);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.showDiffOnly).toBe(true);
    expect(seen[0]!.extraLinesSurroundingDiff).toBe(2);
    expect(seen[0]!.linesOffset).toBeUndefined();
  });
});
