// B224 (owner 2026-10-18, pick C of docs/redesign/b224/SPEC.md): where a dragged pane would land.
//
// A drop in the GAP between two panes of a row inserts the dragged pane there (the panes after it
// shift by one); a drop on a pane's middle swaps the two. This is the pure hit-test: the drag hook
// (`use-pane-drag.ts`) calls it on every pointer move with the visible panes' boxes, the grid draws
// what it returns (a ghost card in the gap, or the swap overlay on the target), and the drop applies
// it (`moveTab` / `swapTabs`). No DOM in here, so every rule below has a unit test.

/** A visible pane's box, in the visible order (the order the grid places them). */
export interface PaneRect {
  tabId: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The band a ghost card stands in: the gap's centre line and the row's vertical extent. */
export interface GapBox {
  x: number;
  top: number;
  height: number;
}

export type DropTarget =
  | { kind: "insert"; index: number; gap: GapBox }
  | { kind: "swap"; tabId: string }
  | null;

/** How far to each side of a gap's centre line (and in from a row's outer edge) the insert zone reaches. */
export const INSERT_ZONE_PX = 40;
/** Panes whose tops differ by at most this share a row. */
const ROW_TOLERANCE_PX = 2;
/** A pointer this far outside a row's outer edge still counts as that edge (the grid's own margin). */
const EDGE_SLACK_PX = 8;

/** The visible panes grouped into rows, each row ordered left to right; indices are visible-order positions. */
export function rowsOf(panes: PaneRect[]): number[][] {
  const rows: { top: number; items: number[] }[] = [];
  panes.forEach((p, i) => {
    const row = rows.find((r) => Math.abs(r.top - p.top) <= ROW_TOLERANCE_PX);
    if (row) row.items.push(i);
    else rows.push({ top: p.top, items: [i] });
  });
  return rows
    .sort((a, b) => a.top - b.top)
    .map((r) => r.items.sort((a, b) => panes[a]!.left - panes[b]!.left));
}

/**
 * The visible-order position the dragged pane takes when it is dropped in front of the pane now at
 * `before` (`before` = the count of panes = the end). Null when that is where it already is.
 */
export function insertIndex(before: number, dragged: number): number | null {
  const index = dragged < before ? before - 1 : before;
  return index === dragged ? null : index;
}

/**
 * What a drop at `pointer` would do. `panes` are the visible panes in visible order, the dragged
 * one included at its HOME box (its place stays empty while it is a card); `draggedId` is never a
 * target: dropping on its own place, or in a gap next to it, is nothing (null).
 */
export function dropTargetAt(pointer: { x: number; y: number }, panes: PaneRect[], draggedId: string): DropTarget {
  const dragged = panes.findIndex((p) => p.tabId === draggedId);
  const { x, y } = pointer;
  if (panes.length === 0) return null;
  // The grid's real outer edges: only there does a row get an edge zone.
  const outerLeft = Math.min(...panes.map((p) => p.left));
  const outerRight = Math.max(...panes.map((p) => p.left + p.width));
  const rows = rowsOf(panes);
  for (const [r, row] of rows.entries()) {
    const top = Math.min(...row.map((i) => panes[i]!.top));
    const height = Math.min(...row.map((i) => panes[i]!.height));
    if (y < top || y > top + height) continue;
    const zones: { from: number; to: number; gapX: number; before: number }[] = [];
    const first = panes[row[0]!]!;
    const last = panes[row[row.length - 1]!]!;
    if (first.left <= outerLeft + ROW_TOLERANCE_PX) {
      zones.push({ from: first.left - EDGE_SLACK_PX, to: first.left + INSERT_ZONE_PX, gapX: first.left, before: row[0]! });
    } else {
      // An inner left edge (next to a tall pane of an earlier row, layouts 3 / 5 / 7): a gap like any
      // other, centred between that pane and this row's first.
      const leftOf = panes
        .filter((p) => p.left + p.width <= first.left + ROW_TOLERANCE_PX && p.top < top + height && p.top + p.height > top)
        .reduce<PaneRect | null>((best, p) => (!best || p.left + p.width > best.left + best.width ? p : best), null);
      const gapX = leftOf ? (leftOf.left + leftOf.width + first.left) / 2 : first.left;
      zones.push({ from: gapX - INSERT_ZONE_PX, to: gapX + INSERT_ZONE_PX, gapX, before: row[0]! });
    }
    for (let k = 0; k + 1 < row.length; k++) {
      const a = panes[row[k]!]!;
      const b = panes[row[k + 1]!]!;
      const gapX = (a.left + a.width + b.left) / 2;
      zones.push({ from: gapX - INSERT_ZONE_PX, to: gapX + INSERT_ZONE_PX, gapX, before: row[k + 1]! });
    }
    // A row's right edge only when no row follows in reading order: otherwise it is the same place
    // as the next row's left edge, and the ghost stands where the pane lands (the next row's start).
    const right = last.left + last.width;
    if (r === rows.length - 1 && right >= outerRight - ROW_TOLERANCE_PX) {
      zones.push({ from: right - INSERT_ZONE_PX, to: right + EDGE_SLACK_PX, gapX: right, before: panes.length });
    }
    const zone = zones.find((z) => x >= z.from && x <= z.to);
    if (zone) {
      if (dragged < 0) return null;
      const index = insertIndex(zone.before, dragged);
      return index === null ? null : { kind: "insert", index, gap: { x: zone.gapX, top, height } };
    }
  }
  const hit = panes.find((p) => x >= p.left && x <= p.left + p.width && y >= p.top && y <= p.top + p.height);
  if (!hit || hit.tabId === draggedId) return null;
  return { kind: "swap", tabId: hit.tabId };
}
