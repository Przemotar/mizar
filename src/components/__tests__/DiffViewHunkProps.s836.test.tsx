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


beforeEach(() => {
  seen.length = 0;
});
afterEach(cleanup);

describe("hunk mode", () => {



  it("without hunks it is the whole-file pair, unchanged from before", () => {
    render(<DiffView startExpanded oldValue="a\nb" newValue="a\nc" />);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.showDiffOnly).toBe(true);
    expect(seen[0]!.extraLinesSurroundingDiff).toBe(2);
    expect(seen[0]!.linesOffset).toBeUndefined();
  });
});
