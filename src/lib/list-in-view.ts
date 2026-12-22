// B762: one answer to "does he see the list's rows" - drawn, not hidden by CSS (B749) and inside the view
// (a restored pane scrolls to its top, then its end, while its list takes over). The cover and the startup trace.

const ROWS = "[data-testid='virtuoso-item-list'] > [data-index]";

/** Not hidden by CSS (Virtuoso hides rows it is still measuring). */
function shown(row: HTMLElement, root: HTMLElement): boolean {
  if (typeof row.checkVisibility === "function") return row.checkVisibility({ visibilityProperty: true });
  for (let el: HTMLElement | null = row; el && el !== root; el = el.parentElement) {
    if (getComputedStyle(el).visibility === "hidden") return false;
  }
  return true;
}

/** Inside the scroll parent's visible area `v` (at least one pixel of it). */
function inside(row: HTMLElement, v: DOMRect): boolean {
  const r = row.getBoundingClientRect();
  return r.height > 0 && r.bottom > v.top && r.top < v.bottom;
}

/** The list in `root` shows a row he can see in `viewport`; with `lastIndex`, that row must be the
 *  list's last (the pane is at its end, where a restored pane opens). */
export function listRowsInView(root: HTMLElement | null, viewport: HTMLElement | null, lastIndex?: number): boolean {
  if (!root || !viewport) return false;
  const rows = root.querySelectorAll<HTMLElement>(lastIndex === undefined ? ROWS : `${ROWS}[data-index='${lastIndex}']`);
  if (!rows.length) return false;
  const v = viewport.getBoundingClientRect();
  // from the end: a pane mostly stands there, so the first row asked is the answer (B905)
  for (let i = rows.length - 1; i >= 0; i--) if (shown(rows[i]!, root) && inside(rows[i]!, v)) return true;
  return false;
}
