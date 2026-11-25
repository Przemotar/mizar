// B430 / B479: whether the Changes view takes an Esc - one rule, read by the view itself and by the
// subagent view under it (which must neither close itself nor let the Esc reach the pane's interrupt
// when the Changes view lets the key pass, and must never take an Esc from a field or a menu).

/** A text field: it keeps its own Esc (the comment editor cancels; the composer is his). */
export function isEditableTarget(target: EventTarget | null): boolean {
  const t = target instanceof HTMLElement ? target : null;
  return !!t && (t.isContentEditable || t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.tagName === "SELECT");
}

const POPUPS = '[role="menu"], [role="listbox"], [role="dialog"]';

/** A menu, listbox or dialog open in `within` (default: the whole page, where Radix portals them);
 *  the hidden conversation's own expanded rows do not count. It closes on its own Esc. */
export function popupOpen(within: ParentNode = document): boolean {
  return Array.from(within.querySelectorAll(POPUPS)).some((el) => !el.closest("[data-testid='transcript']"));
}

/** True when the open Changes view `view` closes on this Esc (its picker or itself). */
export function changesViewTakesEscape(view: Element, target: EventTarget | null): boolean {
  const t = target instanceof HTMLElement ? target : null;
  if (!t || isEditableTarget(t)) return false;
  const paneEl = view.closest(".lc-pane");
  if (!view.contains(t) && !paneEl?.contains(t)) return false;
  // a menu or popover open in this pane (other than the picker) closes first, on its own Esc
  return !(paneEl && popupOpen(paneEl));
}
