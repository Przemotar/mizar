// T1746 item 13 (s832) — the collapsible diff, extracted from FileEditToolUI so the Bash widget
// renders a `bashEditDiff` with the SAME component the Edit widget uses.
//
// The card asked for exactly that, and for a reason: two diff renderers drift, and the operator
// then has to learn which widget he is looking at before he can read the change. Nothing about the
// rendering changed in the extraction — the styles, the collapse-by-default and the
// showDiffOnly/extraLines settings are the ones FileEditToolUI shipped with (T569 #20).

import { ChevronDown, ChevronUp } from "lucide-react";
import { memo, useContext, useMemo, useState, type ReactNode } from "react";
import ReactDiffViewer, { DiffMethod } from "react-diff-viewer-continued";
import { useIsDark } from "@/lib/claude-theme";
import type { DiffHunk } from "@/lib/unified-diff";
import { DeferredMount } from "./DeferredMount";
import { ToolOutputExpandedContext } from "./tool-output-context";

/**
 * s839 — how many diff lines a card draws before it stops and offers the rest on a click.
 *
 * Not a taste number: the expanded body is already capped at `maxHeight: 400px` below, and a diff
 * line measures 12px on ~1.4 line-height, so ~24 lines is exactly one scroll-height. Everything
 * past it was DOM the operator had to scroll a nested box to reach — paid for on every layout, in
 * every pane. MEASURED cost of not capping (tools/claude-launcher/scripts/perf-harness.mjs,
 * owner's transcript, diffs expanded, four panes): scroll p95 764.7ms, 50% long frames.
 */
export const DIFF_LINE_CAP = 24;

/**
 * L16 point 4 (owner, s845 11:03) - INTRA-LINE highlighting.
 *
 * An Edit that changed `- **When**` into `16. **When**` inside a ~500-character wrapped line drew
 * the whole line removed and the whole line re-added, with no mark on the three characters that
 * actually moved: "was the same text replaced by the same text?".
 *
 * The renderer was already computing a per-line word diff - with `DiffMethod.LINES`, which diffs
 * the two LINES against each other and therefore returns one added and one removed chunk covering
 * the entire row (`compute-lines.js: computeDiff`). `WORDS` (jsdiff's `diffWords`) is what makes
 * the changed fragment its own `<ins>`/`<del>`, which the word tints above then colour. The
 * whitespace-preserving variant is deliberately NOT used: `diffWordsWithSpace` marks a re-indent
 * as a change on every word of the line, which is the noisy half of the same feature.
 *
 * COST, measured on this tree (`scripts/diff-perf-s845.mjs`, the library's own `computeLineInformation`
 * over a 500-line file with 50 edited lines): see the L16 report - the extra work is bounded by the
 * CHANGED lines, not by the file, and the card's 24-line cap is upstream of it either way.
 */
export const DIFF_COMPARE_METHOD = DiffMethod.WORDS;

/** Split one hunk at the cap, so a long hunk shows its head and offers the rest. */
function capHunkText(text: string, cap: number): { head: string; hidden: number } {
  const lines = text.split("\n");
  if (lines.length <= cap) return { head: text, hidden: 0 };
  return { head: lines.slice(0, cap).join("\n"), hidden: lines.length - cap };
}

interface Props {
  oldValue: string;
  newValue: string;
  /** Row drawn above the toggle (e.g. "Updated <file> (+1 -4)"). */
  header?: ReactNode;
  /** Label for the expand toggle; the collapse label mirrors it. */
  label?: string;
  /** s836 point H: open on first render - the "File diffs: Expanded" switch asked to SEE the diff,
   *  not to be given one more thing to click. A click still collapses it (the click always wins). */
  startExpanded?: boolean;
  /**
   * s836 point L: the SECOND way to feed this renderer - the hunks of a unified diff (a Bash edit,
   * read back from git). One viewer per hunk, each numbered from the hunk's own `@@` start, so the
   * numbers are the file's rather than a count of the fragment.
   *
   * When present it wins over oldValue/newValue: a caller has either a whole-file pair or hunks.
   */
  hunks?: DiffHunk[];
}

/**
 * s836 point L: the wrapping rules, applied to every diff this renderer draws.
 *
 * `pre-wrap` + `anywhere` on the CONTENT cell only - the gutter keeps its own column, so a wrapped
 * 300-character line stays lined up under its line number instead of pushing the whole table into
 * a horizontal scrollbar. The owner's decision was "always wrap"; there is deliberately no
 * wrap/scroll switch in the Display menu.
 */
export const WRAP_STYLES = {
  variables: {
    light: {
      diffViewerBackground: "transparent",
      addedBackground: "var(--lc-diff-added-bg)",
      removedBackground: "var(--lc-diff-removed-bg)",
      // L16 point 4: the word tints. The library defaults are GitHub's `#acf2bd` / `#fdb8c0`,
      // which are neither this palette nor theme-aware; both themes point at the same token pair
      // because the token itself flips with `:root.dark`.
      wordAddedBackground: "var(--lc-diff-added-word-bg)",
      wordRemovedBackground: "var(--lc-diff-removed-word-bg)",
    },
    dark: {
      diffViewerBackground: "transparent",
      addedBackground: "var(--lc-diff-added-bg)",
      removedBackground: "var(--lc-diff-removed-bg)",
      wordAddedBackground: "var(--lc-diff-added-word-bg)",
      wordRemovedBackground: "var(--lc-diff-removed-word-bg)",
    },
  },
  line: {
    fontFamily: "var(--font-mono) !important",
    fontSize: "12px !important",
  },
  // A css STRING, not an object: `!important` is what beats the library's own
  // `white-space: pre` on the content cell, and the object form types it away.
  contentText:
    "white-space: pre-wrap !important; overflow-wrap: anywhere !important; word-break: break-word !important;",
  content: {
    width: "100%",
  },
  // s837 point 30 (owner, shots 14-15): in the expanded diff a line "wrapped" so that one word
  // ("ka", ":", "window") landed on the second row while the rest was cut off on the right, readable
  // only by dragging. It was never a wrapping bug. react-diff-viewer-continued's own table carries
  // `min-width: 1000px; overflow-x: auto` and sizes each `pre` to `width: fit-content`
  // (node_modules/react-diff-viewer-continued/lib/cjs/src/styles.js, `diffContainer`), so the diff
  // wrapped at ONE THOUSAND PIXELS whatever the pane measured — and our container, which clips
  // instead of scrolling (s836 point L), hid the difference.
  //
  // The owner's law (11:06): a session element must never need horizontal scrolling; everything
  // wraps. So the table is the parent's width, its columns are laid out fixed (the gutter keeps the
  // library's 50 px, the content cell takes the rest), and no `pre` inside it sizes to its content.
  diffContainer:
    "min-width: 0 !important; width: 100% !important; max-width: 100% !important; " +
    "table-layout: fixed !important; overflow-x: hidden !important; " +
    "& pre { width: auto !important; max-width: 100% !important; }",
};

export const DiffView = memo(function DiffView({
  oldValue,
  newValue,
  header,
  label = "Show diff",
  startExpanded = false,
  hunks,
}: Props) {
  // O19: LIVE - this component is memoised, so a theme switch would otherwise leave it on the
  // palette it was born with (measured at 1.14:1 by the gate's contrast scan).
  const dark = useIsDark();
  // T1759 (B contract, s845 09:58): "max two levels, never a fold inside a step". This context is
  // set exactly when the widget was reached by an explicit expansion (a card step, an opened tool
  // row), and in that case the diff IS the content the click asked for - a second "Show diff"
  // under it is the third level the owner said he could not navigate.
  const reachedByExpansion = useContext(ToolOutputExpandedContext);
  const [expanded, setExpanded] = useState(startExpanded || reachedByExpansion);
  /** s839: the cap is the default; one click lifts it for THIS card, and it stays lifted. */
  const [uncapped, setUncapped] = useState(false);
  // How tall the body will be once it mounts — the placeholder reserves exactly this, so filling
  // it in moves nothing on the page.
  const { estHeight, hiddenLines } = useMemo(() => {
    const lineCount = hunks?.length
      ? hunks.reduce((n, h) => n + Math.max(h.oldText.split("\n").length, h.newText.split("\n").length), 0)
      : Math.max(oldValue.split("\n").length, newValue.split("\n").length);
    const shown = uncapped ? lineCount : Math.min(lineCount, DIFF_LINE_CAP * (hunks?.length || 1));
    return { estHeight: Math.min(400, Math.max(24, shown * 17)), hiddenLines: lineCount - shown };
  }, [hunks, oldValue, newValue, uncapped]);
  return (
    <div data-testid="diff-view" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      {header}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        style={{
          alignSelf: "flex-start",
          fontSize: 12,
          color: "var(--fg-secondary)",
          background: "transparent",
          border: "none",
          cursor: "pointer",
          padding: 0,
          opacity: 0.85,
        }}
      >
        {expanded ? <ChevronUp size={12} aria-hidden style={{ verticalAlign: "-2px", marginRight: 4 }} /> : <ChevronDown size={12} aria-hidden style={{ verticalAlign: "-2px", marginRight: 4 }} />}
        {expanded ? "Collapse diff" : label}
      </button>
      {expanded && (
        <DeferredMount minHeight={estHeight}>
        <div
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            background: "var(--bg-elevated)",
            borderRadius: 4,
            // s836 point L: lines WRAP, so nothing needs a horizontal scrollbar. Only the
            // vertical axis scrolls.
            overflowX: "hidden",
            overflowY: "auto",
            maxHeight: "400px",
          }}
        >
          {hunks && hunks.length > 0 ? (
            hunks.map((h, i) => (
              <div key={`${h.header}-${i}`} data-testid="diff-hunk">
                {/* The `@@` line is the hunk SEPARATOR, not a line of the file. */}
                <div
                  data-testid="diff-hunk-separator"
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: 11,
                    color: "var(--fg-muted)",
                    padding: "3px 6px",
                    borderTop: i === 0 ? undefined : "1px solid var(--border)",
                    overflowWrap: "anywhere",
                  }}
                >
                  {h.header}
                </div>
                <ReactDiffViewer
                  oldValue={uncapped ? h.oldText : capHunkText(h.oldText, DIFF_LINE_CAP).head}
                  newValue={uncapped ? h.newText : capHunkText(h.newText, DIFF_LINE_CAP).head}
                  splitView={false}
                  compareMethod={DIFF_COMPARE_METHOD}
                  useDarkTheme={dark}
                  hideLineNumbers={false}
                  showDiffOnly={false}
                  linesOffset={Math.max(0, h.oldStart - 1)}
                  styles={WRAP_STYLES}
                />
              </div>
            ))
          ) : (
            <ReactDiffViewer
              oldValue={uncapped ? oldValue : capHunkText(oldValue, DIFF_LINE_CAP).head}
              newValue={uncapped ? newValue : capHunkText(newValue, DIFF_LINE_CAP).head}
              splitView={false}
              compareMethod={DIFF_COMPARE_METHOD}
              useDarkTheme={dark}
              hideLineNumbers={false}
              showDiffOnly={true}
              extraLinesSurroundingDiff={2}
              styles={WRAP_STYLES}
            />
          )}
        </div>
        </DeferredMount>
      )}
      {expanded && !uncapped && hiddenLines > 0 && (
        <button
          type="button"
          data-testid="diff-show-all"
          onClick={() => setUncapped(true)}
          style={{
            alignSelf: "flex-start",
            fontSize: 11,
            color: "var(--fg-muted)",
            background: "transparent",
            border: "none",
            cursor: "pointer",
            padding: 0,
          }}
        >
          {`\u2026 ${hiddenLines} more line${hiddenLines === 1 ? "" : "s"} \u2014 show all`}
        </button>
      )}
    </div>
  );
});
