// T1811 (owner s848, P0): an Esc aimed at one session interrupted another one too.
//
// Measured: every mounted StreamView listened for Escape on `window` and interrupted ITS OWN
// session whenever its turn was open, so one keypress interrupted every busy pane at once. The
// transcripts show it: two sessions, project-a and project-b, both logged
// "[Request interrupted by user]" at 2026-09-22T17:51:27.408Z and .412Z - 4 ms apart, one key.
//
// The rule: an Esc interrupts a pane only when the keypress happened INSIDE that pane (the
// composer, the transcript, any control of it). With nothing focused (the key lands on <body>)
// it goes to the one active pane. Anywhere else - another pane, a dialog, the sidebar - it
// interrupts nothing. An Esc some other handler already consumed (a popover closing) is not an
// interrupt either.

/** Does this Escape keydown interrupt the pane rooted at `paneRoot`? */
export function escapeInterruptsPane(
  e: Pick<KeyboardEvent, "key" | "defaultPrevented" | "target">,
  paneRoot: Element | null,
  paneIsActive: boolean,
): boolean {
  return e.key === "Escape" && keyTargetsPane(e, paneRoot, paneIsActive);
}

/** T1814: the same rule for any window-level key a pane acts on (the permission prompt's Y / N /
 *  Esc): the key belongs to the pane it was pressed in; nothing focused -> the one active pane;
 *  anywhere else, or already consumed -> no pane. */
export function keyTargetsPane(
  e: Pick<KeyboardEvent, "defaultPrevented" | "target">,
  paneRoot: Element | null,
  paneIsActive: boolean,
): boolean {
  if (e.defaultPrevented || !paneRoot) return false;
  const target = e.target;
  if (target instanceof Node && paneRoot.contains(target)) return true;
  const nothingFocused =
    target === null ||
    target === paneRoot.ownerDocument.body ||
    target === paneRoot.ownerDocument.documentElement ||
    target === paneRoot.ownerDocument;
  return nothingFocused && paneIsActive;
}
