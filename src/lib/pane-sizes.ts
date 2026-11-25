// T1638 / R3 (s829) — draggable pane boundaries for the flat CSS grid.
//
// THE CONSTRAINT THAT SHAPES THIS FILE. `GridLayout` is a FLAT grid on purpose: T254 (s111)
// replaced nested `react-resizable-panels` because every pane count had a different nesting tree,
// so changing the count remounted the PaneShells — and a remount calls `xterm.dispose()`, losing
// the live Claude Code session inside. The trade-off written into that component was "lost
// drag-to-resize handles… stability over feature". R3 is the ratified decision to get the feature
// back WITHOUT giving the stability up.
//
// So: no nesting, no extra wrappers around panes, no change to the children React sees. The grid's
// own `grid-template-columns` / `-rows` are driven from a number here, and the handles are absolute
// overlays positioned by percentage. Nothing in this file can cause a remount.
//
// Percentages, not pixels: a percentage survives a window resize, a monitor change and a restore
// from a persisted snapshot without ever having been measured. Pixels would need layout, and
// layout is exactly what unit tests cannot see.

/** Fractions of the grid along one axis; always sums to 100. */
export type Fractions = number[];

export interface PaneSizes {
  cols: Fractions;
  rows: Fractions;
}

/**
 * Neither axis may collapse a pane to nothing. 12 % of the window is roughly the width at which a
 * pane statusline still reads — below that the user has hidden a session rather than shrunk it,
 * and hiding is what SOLO mode is for. DESIGN CHOICE made by Opus in s829 (no owner present).
 */
export const MIN_FRACTION = 12;

/**
 * The defaults are the CSS templates that shipped, restated as numbers.
 *
 * s839 owner observation 12 ("Why do the panes not split in half?"): layout 3 used to be a
 * dominant left pane spanning both rows over a 60/40 split — so with two sessions and a docked
 * raw terminal one tile got 60 % of the window and the other two 20 % each.
 *
 * s841 observation 16, his correction to the fix: the defect was the 60/40, not the shape. Three
 * tiles are TWO columns of equal width with the right one split in half — the left pane keeps a
 * readable width instead of losing a third of the window to a terminal tile.
 */
export function defaultSizes(paneCount: number): PaneSizes {
  switch (paneCount) {
    case 2:
      return { cols: [50, 50], rows: [100] };
    case 3:
      return { cols: [50, 50], rows: [50, 50] };
    case 4:
      return { cols: [50, 50], rows: [50, 50] };
    case 5:
    case 6:
      return { cols: [100 / 3, 100 / 3, 100 / 3], rows: [50, 50] };
    default: {
      // 1 pane (or an impossible count) has no boundary to drag.
      if (!Number.isInteger(paneCount) || paneCount <= 6) return { cols: [100], rows: [100] };
      // T1805 (s848): past six the grid keeps growing instead of giving up - 7-8 panes are 4x2,
      // then the squarest grid that holds them. Every track is an even share of the axis.
      const cols = paneCount <= 8 ? 4 : Math.ceil(Math.sqrt(paneCount));
      const rows = Math.ceil(paneCount / cols);
      return { cols: Array(cols).fill(100 / cols), rows: Array(rows).fill(100 / rows) };
    }
  }
}

/**
 * T1807 (owner s848 23:42: "one should be full height, so there is no empty field"): which panes
 * span more than one cell so a grid of `cols` x `rows` holds `count` panes with no empty cell.
 * Two-row grids: the first N panes take the full height (N = the empty cells). Taller grids: the
 * last pane takes the rest of its row. Keyed by the 1-based visible slot. Three panes have their
 * own named areas in CSS and span nothing here.
 */
export function fillSpans(count: number, cols: number, rows: number): Record<number, { rows?: number; cols?: number }> {
  const empty = cols * rows - count;
  if (count === 3 || empty <= 0 || count < 2) return {};
  if (rows === 2) {
    const out: Record<number, { rows: number }> = {};
    for (let slot = 1; slot <= empty; slot++) out[slot] = { rows: 2 };
    return out;
  }
  return { [count]: { cols: empty + 1 } };
}

/** Does this layout have anything to drag on this axis? */
export function boundaryCount(fractions: Fractions): number {
  return Math.max(0, fractions.length - 1);
}

/**
 * Move ONE boundary by `deltaPct`, taking from one neighbour and giving to the other.
 *
 * Only the two panes touching the boundary change — the rest of the row keeps its size exactly.
 * That is what a user means by dragging a divider, and it is also what makes the operation safe:
 * the sum cannot drift, so a hundred drags cannot accumulate into a broken template.
 *
 * The clamp is applied to the RESULT, not to the delta, so dragging past the limit parks the
 * boundary at the limit instead of ignoring the gesture (an unresponsive handle reads as broken).
 */
export function resizeBoundary(fractions: Fractions, boundary: number, deltaPct: number): Fractions {
  if (boundary < 0 || boundary >= fractions.length - 1) return fractions;
  const a = fractions[boundary]!;
  const b = fractions[boundary + 1]!;
  const pair = a + b;
  // Both sides must clear the minimum, which also bounds the delta from both directions.
  const nextA = Math.min(Math.max(a + deltaPct, MIN_FRACTION), pair - MIN_FRACTION);
  if (!Number.isFinite(nextA)) return fractions;
  const out = fractions.slice();
  out[boundary] = nextA;
  out[boundary + 1] = pair - nextA;
  return out;
}

/**
 * `[60, 40]` → `"60fr 40fr"`. Rounded to two decimals so the DOM attribute stays readable.
 *
 * `fr`, not `%` (s839, measured in the render audit): a PERCENTAGE track resolves against the
 * grid's content box and knows nothing about the 8 px gutters between tiles, so `33.33% ×3` plus
 * two gaps is 16 px WIDER than the grid — the last tile was clipped by the window edge and lost
 * its right border. `fr` divides what is left after the gaps, so the same numbers mean the same
 * ratio and the row always fits. The numbers themselves stay percentages everywhere else, which
 * is what makes a stored layout portable across window sizes.
 */
export function template(fractions: Fractions): string {
  return fractions.map((f) => `${Math.round(f * 100) / 100}fr`).join(" ");
}

/**
 * Where handle `i` sits, as a percentage from the start of the axis: the cumulative size of
 * everything before it. Pure, so a test can assert handle placement without a layout engine.
 */
export function boundaryOffset(fractions: Fractions, boundary: number): number {
  let sum = 0;
  for (let i = 0; i <= boundary; i++) sum += fractions[i] ?? 0;
  return sum;
}

/**
 * B106 (owner 2026-10-09, his screenshot): where the drag handles may be drawn. A boundary exists
 * only between cells that are not one pane: in a two-row grid the first `empty` panes take the
 * full height (`fillSpans`), so the ROW boundary starts right of them - it used to run across the
 * tall left pane in every layout but the 3-pane one, a highlight over a pane where nothing can be
 * dragged. In a taller grid the last pane spans the end of the last row, so a COLUMN boundary
 * inside that span stops above it. Percentages of the grid.
 */
export function handleExtents(
  count: number,
  cols: Fractions,
  rows: Fractions,
): { rowFromPct: number; colToPct: (boundary: number) => number } {
  const empty = cols.length * rows.length - count;
  const spans = fillSpans(count, cols.length, rows.length);
  const tall = Object.values(spans).filter((s) => s.rows).length || (count === 3 && rows.length === 2 ? 1 : 0);
  const rowFromPct = tall > 0 ? boundaryOffset(cols, tall - 1) : 0;
  const wide = spans[count]?.cols ?? 0;
  const lastRowTop = rows.length > 1 ? boundaryOffset(rows, rows.length - 2) : 100;
  const colToPct = (boundary: number) =>
    wide > 1 && empty > 0 && boundary >= cols.length - wide ? lastRowTop : 100;
  return { rowFromPct, colToPct };
}

/**
 * A stored snapshot is data from a previous version of this app, i.e. untrusted input. Anything
 * that is not a sane fraction list for THIS pane count is discarded in favour of the defaults —
 * a grid rendered from a corrupt template is a window with no visible sessions in it.
 */
export function sanitize(raw: unknown, paneCount: number): PaneSizes {
  const fallback = defaultSizes(paneCount);
  const okAxis = (v: unknown, expected: number): Fractions | null => {
    if (!Array.isArray(v) || v.length !== expected) return null;
    if (!v.every((n) => typeof n === "number" && Number.isFinite(n) && n >= MIN_FRACTION - 0.01)) return null;
    const sum = v.reduce((a, b) => a + b, 0);
    // Allow rounding noise from thirds, reject anything that would leave the grid short or overflowing.
    return Math.abs(sum - 100) < 0.5 ? (v as Fractions) : null;
  };
  const r = raw as Partial<PaneSizes> | null | undefined;
  return {
    cols: okAxis(r?.cols, fallback.cols.length) ?? fallback.cols,
    rows: okAxis(r?.rows, fallback.rows.length) ?? fallback.rows,
  };
}

/**
 * B155 (no top bar): the grid's top-left and top-right panes carry what floats over the window's top
 * corners - the hidden sidebar's toggle + search (top left) and Windows' caption buttons (top
 * right). Returns "tl", "tr", "tl tr" or undefined. `solo`: null when nothing is solo, else whether
 * THIS pane is the solo one (it alone fills the grid).
 */
/**
 * B213 (owner report 2026-10-16 14:08: dragging a pane by its header stopped working): since B155 the
 * empty parts of EVERY pane header dragged the window (no top bar), and a window drag wins over the
 * pane's own drag, so only the grip still moved a pane. Only the top row's headers sit where a title
 * bar was; those keep the window drag. A pane moves by its grip alone (owner 2026-10-18, after the
 * Claude app, which moves no panes); a lower header's empty parts do nothing. Solo: the one pane is top.
 */
export function gridTopRow(slot: number | undefined, count: number, columns: number, solo: boolean | null): boolean {
  if (solo !== null) return solo;
  if (!slot || count <= 0) return false;
  return slot <= Math.max(1, Math.min(columns, count));
}

export function gridCorner(slot: number | undefined, count: number, columns: number, solo: boolean | null): string | undefined {
  if (solo !== null) return solo ? "tl tr" : undefined;
  if (!slot || count <= 0) return undefined;
  const right = Math.max(1, Math.min(columns, count));
  const parts: string[] = [];
  if (slot === 1) parts.push("tl");
  if (slot === right) parts.push("tr");
  return parts.length ? parts.join(" ") : undefined;
}
