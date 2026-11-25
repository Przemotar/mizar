// T1770 F3 (owner ruling s847 11:14) — the ONE centred column of the session view.
//
// Everything below the pane header lives inside it: the stream, the AskUserQuestion menus, the
// composer and the bottom status bar. They narrow together, so the composer never runs 2559 px
// wide under a 900-px conversation. The pane header stays outside (full width) - that is the only
// element the owner exempted.
//
// The bottom bar at a narrow column: B28 (owner 2026-09-29) - one line, always. The column is the
// `lc-col` container, so the bar's collapse rules in `styles.css` measure the width it really gets
// (capped or not) and shed items in the owner's order instead of wrapping.

import type { ReactNode } from "react";

/** T1770 F3: the session view's max content width, in px. B168 (owner 2026-10-13): fixed at the
 *  value he had set (the Display panel's "Session width" is gone). */
export const CONTENT_MAX_WIDTH = 800;

export function ContentWidthColumn({ children }: { children: ReactNode }) {
  return (
    <div
      data-testid="content-width-column"
      data-max-width={String(CONTENT_MAX_WIDTH)}
      className="lc-content-col lc-content-col--capped"
      // T1841: the column carries the conversation's insets as padding, so its INNER box is the
      // conversation's box; the cap therefore adds them back (border-box).
      style={{ maxWidth: `calc(${CONTENT_MAX_WIDTH}px + var(--lc-col-pad-l) + var(--lc-col-pad-r))`, margin: "0 auto" }}
    >
      {children}
    </div>
  );
}

/**
 * T1783 (owner s847 09:09) — the same cap, applied INSIDE a scroll container.
 *
 * The scrollbar belongs at the right edge of the window, not at the conversation's width. A width limit
 * on the element that scrolls puts its scrollbar at the limit, mid-window; the limit belongs to
 * the CONTENT. So the stream's scroller is the full pane and the rows sit in this block. It is a
 * plain block, not the flex column above: inside an `overflow-y: auto` parent a flex container
 * would start negotiating the rows' heights with Virtuoso, which owns them.
 */
export function ContentWidthBlock({
  children,
  testId = "content-width-block",
  hidden = false,
}: {
  children: ReactNode;
  /** B64: kept mounted but not drawn (the subagent panel while a question card is open). */
  hidden?: boolean;
  /** T1829: a second block (the subagent panel's) names itself, so a query for the stream's block
   *  still finds exactly one. */
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      data-max-width={String(CONTENT_MAX_WIDTH)}
      hidden={hidden || undefined}
      style={{ maxWidth: CONTENT_MAX_WIDTH, margin: "0 auto" }}
    >
      {children}
    </div>
  );
}
