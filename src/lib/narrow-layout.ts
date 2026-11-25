// T1746 item 5 (s832) — the layout at a narrow window.
//
// WHAT HE SAW (Image #7): at roughly half a 1512 pt screen the right file panel was cut off and the
// pane scrolled sideways. The split is expressed in PERCENTAGES, so it never "runs out" — it just
// keeps dividing until both halves are too narrow to hold their own content, and the overflow goes
// horizontal. A percentage split has no floor; this file gives it one.
//
// The rule: below the breakpoint the right pane stops being a COLUMN and becomes an OVERLAY on top
// of the conversation — the same move the left sidebar already makes. The transcript then keeps the
// whole window width, which is the thing he is actually reading.
//
// The number: minWidth is 720 (item 6). A usable transcript column measured against this app's own
// type is ~420 px, and the drawer's editor is unusable under ~320; 420 + 320 + the splitter is just
// past 750, so anything under ~760 cannot hold both. 780 is that boundary with a small margin, so
// the overlay engages BEFORE the columns start cutting content rather than at the moment they do.
export const NARROW_BREAKPOINT_PX = 780;

export type RightPaneMode = "split" | "overlay";

/**
 * Split or overlay, from the window's inner width.
 *
 * `<= 0` / NaN (a headless or not-yet-measured window) answers "split": the wide layout is the one
 * that has always shipped, so an unknown width must not silently change what the app looks like.
 */
export function rightPaneMode(windowWidth: number): RightPaneMode {
  if (!Number.isFinite(windowWidth) || windowWidth <= 0) return "split";
  return windowWidth < NARROW_BREAKPOINT_PX ? "overlay" : "split";
}

/** True when the window is narrow enough that the right pane must not take a column. */
export function isNarrowWindow(windowWidth: number): boolean {
  return rightPaneMode(windowWidth) === "overlay";
}

/** T1843 visual audit H6 (s850): below this PANE width the pane's side panel (Context, Files, ...)
 *  stops taking a 300 px column and floats over the conversation instead. Measured in the audit: a
 *  quarter pane of a 4-pane grid kept ~250 px of conversation next to the rail, and with the file
 *  drawer open the table scrolled sideways and the composer and status line were cut. 720 = a
 *  ~420 px readable transcript + the 300 px rail. */
export const SIDE_PANEL_OVERLAY_PX = 720;

export type SidePanelMode = "column" | "overlay";

/** Column or overlay, from the pane's own width. Unknown (0 / NaN, not measured yet) = column: the
 *  layout that has always shipped. */
export function sidePanelMode(paneWidth: number, stackWidth = 300): SidePanelMode {
  if (!Number.isFinite(paneWidth) || paneWidth <= 0) return "column";
  // B61: the same ~420 px of readable transcript next to a WIDER stack (the repo view is 460 px).
  return paneWidth < SIDE_PANEL_OVERLAY_PX + Math.max(0, stackWidth - 300) ? "overlay" : "column";
}

/** B61: the repo view's column width (`.lc-side-stack.has-repo` in shell.css). */
export const REPO_STACK_PX = 460;

/**
 * B395: two pane widths that give the same side-panel mode for both stacks (the 300 px rail and the
 * repo view). The pane keeps a width it measured until a new one crosses a breakpoint: a window
 * resize used to re-render every pane on every pixel of width it moved through.
 */
export function sameSidePanelModes(a: number, b: number): boolean {
  return sidePanelMode(a) === sidePanelMode(b) && sidePanelMode(a, REPO_STACK_PX) === sidePanelMode(b, REPO_STACK_PX);
}

/** s836 point 14 / F9: below this composer width the placeholder drops to its short form - the
 *  long hint was being cut mid-shortcut in side panes (~430 px). The number is the audit's. */
export const NARROW_COMPOSER_PX = 520;
/** L004 finding 17 (audit s853): between NARROW and this width (two panes side by side) the full hint
 *  was cut with an ellipsis; that band gets the hint without the history / broadcast tail. */
export const MEDIUM_COMPOSER_PX = 760;
