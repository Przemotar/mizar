// B762 (verified 3.12 on his restart: restored panes showed "empty, then the content, then empty again
// with only the header at the top, then the content"): a row the list has drawn is not a row he sees.
// Virtuoso keeps its first rows hidden while it measures them (B749), and a row can be drawn while the
// pane is scrolled elsewhere - at its top, the banner alone. One answer to "does he see the list's
// rows", for the restore cover and the startup trace.

const ROWS = "[data-testid='virtuoso-item-list'] > [data-index]";

/** Not hidden by CSS (Virtuoso hides rows it is still measuring). */
function shown(row: HTMLElement, root: HTMLElement): boolean {
  if (typeof row.checkVisibility === "function") return row.checkVisibility({ visibilityProperty: true });
  for (let el: HTMLElement | null = row; el && el !== root; el = el.parentElement) {
    if (getComputedStyle(el).visibility === "hidden") return false;
  }
  return true;
}

/** Inside the scroll parent's visible area (at least one pixel of it). */
function inside(row: HTMLElement, viewport: HTMLElement): boolean {
  const r = row.getBoundingClientRect();
  const v = viewport.getBoundingClientRect();
  return r.height > 0 && r.bottom > v.top && r.top < v.bottom;
}

/** The list in `root` shows a row he can see in `viewport`; with `lastIndex`, that row must be the
 *  list's last (the pane is at its end, where a restored pane opens). */
export function listRowsInView(root: HTMLElement | null, viewport: HTMLElement | null, lastIndex?: number): boolean {
  if (!root || !viewport) return false;
  const rows = root.querySelectorAll<HTMLElement>(lastIndex === undefined ? ROWS : `${ROWS}[data-index='${lastIndex}']`);
  for (const row of rows) if (shown(row, root) && inside(row, viewport)) return true;
  return false;
}
