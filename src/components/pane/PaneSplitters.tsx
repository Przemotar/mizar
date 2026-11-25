// T1638 / R3 (s829) — the drag handles over the pane grid.
//
// They are absolute overlays, NOT grid items. Two reasons, both load-bearing:
//   · adding real children to `.lc-grid` would change what CSS grid auto-places and what React
//     reconciles around the PaneShells — the T254 remount scar (a remount disposes a live xterm);
//   · an overlay positioned by PERCENTAGE needs no measurement, so it is correct before first
//     paint and testable without a layout engine.
//
// Every handle is also a real control, not a decorative strip: it is focusable, it has a role and
// an accessible name, and the arrow keys move it. Fifteen hand-rolled overlays in this app have no
// keyboard path at all (the contract's accessibility item); this one is not the sixteenth.

import { useCallback, useRef } from "react";
import { boundaryCount, boundaryOffset, resizeBoundary, type Fractions } from "@/lib/pane-sizes";

interface Props {
  cols: Fractions;
  rows: Fractions;
  onChange: (next: { cols: Fractions; rows: Fractions }) => void;
  onReset: () => void;
  /** s841 obs 16: where a ROW handle starts, as a percentage of the width. In the 3-tile layout
   *  the row boundary exists only inside the right column (the left pane spans both rows), and a
   *  handle drawn across the left pane would be a control that does nothing where it is drawn. */
  rowHandleFromPct?: number;
  /** B106: where a COLUMN handle ends (percent of the height); a pane spanning the last row's end
   *  has no boundary inside it. Default: the full height. */
  colHandleToPct?: (boundary: number) => number;
}

/** One keypress moves a boundary by this much. Coarse enough to be useful, fine enough to aim. */
const KEY_STEP = 2;

export function PaneSplitters({ cols, rows, onChange, onReset, rowHandleFromPct = 0, colHandleToPct }: Props) {
  // The drag reads the grid's own box at pointer-down: a delta in pixels only becomes a delta in
  // percent once you know how wide the thing is, and that width is not knowable earlier. It also
  // snapshots the fractions AS THEY WERE at pointer-down — see `move()` for why that is load-bearing.
  const dragRef = useRef<{
    axis: "cols" | "rows";
    index: number;
    startPx: number;
    sizePx: number;
    startCols: Fractions;
    startRows: Fractions;
  } | null>(null);

  const begin = useCallback(
    (axis: "cols" | "rows", index: number) => (e: React.PointerEvent<HTMLDivElement>) => {
      const grid = e.currentTarget.parentElement;
      if (!grid) return;
      const box = grid.getBoundingClientRect();
      dragRef.current = {
        axis,
        index,
        startPx: axis === "cols" ? e.clientX : e.clientY,
        sizePx: axis === "cols" ? box.width : box.height,
        startCols: cols,
        startRows: rows,
      };
      e.currentTarget.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    },
    [cols, rows],
  );

  const move = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const d = dragRef.current;
      if (!d || d.sizePx <= 0) return;
      const px = (d.axis === "cols" ? e.clientX : e.clientY) - d.startPx;
      const deltaPct = (px / d.sizePx) * 100;
      // The delta is measured from the pointer-DOWN origin, so it must be applied to the fractions
      // AS THEY WERE at pointer-down (`d.startCols` / `d.startRows`) — never to the live props,
      // which the previous pointermove has already advanced. Applying an origin-relative delta to
      // an already-moved split re-adds the whole movement on every event, so the boundary reaches
      // the clamp within a few pixels of drag (D1, s829 live smoke: -100 px moved the handle
      // -438 px). Recomputing from the snapshot also keeps the handle glued to the pointer after
      // it has hit a limit, instead of drifting away from it.
      const next =
        d.axis === "cols"
          ? { cols: resizeBoundary(d.startCols, d.index, deltaPct), rows: d.startRows }
          : { cols: d.startCols, rows: resizeBoundary(d.startRows, d.index, deltaPct) };
      onChange(next);
    },
    [onChange],
  );

  const end = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      /* capture already gone (pointer left the window) — nothing to release */
    }
  }, []);

  const onKey = (axis: "cols" | "rows", index: number) => (e: React.KeyboardEvent<HTMLDivElement>) => {
    const back = axis === "cols" ? "ArrowLeft" : "ArrowUp";
    const fwd = axis === "cols" ? "ArrowRight" : "ArrowDown";
    if (e.key !== back && e.key !== fwd && e.key !== "Home") return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Home") {
      onReset();
      return;
    }
    const delta = e.key === fwd ? KEY_STEP : -KEY_STEP;
    onChange(
      axis === "cols"
        ? { cols: resizeBoundary(cols, index, delta), rows }
        : { cols, rows: resizeBoundary(rows, index, delta) },
    );
  };

  const handles = [];
  for (let i = 0; i < boundaryCount(cols); i++) {
    const at = boundaryOffset(cols, i);
    handles.push(
      <div
        key={`c${i}`}
        className="lc-splitter lc-splitter-v"
        style={{ left: `${at}%`, bottom: `${100 - (colHandleToPct?.(i) ?? 100)}%` }}
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize the boundary between column ${i + 1} and column ${i + 2} (arrow keys; Home resets)`}
        aria-valuenow={Math.round(at)}
        aria-valuemin={0}
        aria-valuemax={100}
        tabIndex={0}
        onPointerDown={begin("cols", i)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onDoubleClick={onReset}
        onKeyDown={onKey("cols", i)}
      />,
    );
  }
  for (let i = 0; i < boundaryCount(rows); i++) {
    const at = boundaryOffset(rows, i);
    handles.push(
      <div
        key={`r${i}`}
        className="lc-splitter lc-splitter-h"
        style={{ top: `${at}%`, left: `${rowHandleFromPct}%` }}
        role="separator"
        aria-orientation="horizontal"
        aria-label={`Resize the boundary between row ${i + 1} and row ${i + 2} (arrow keys; Home resets)`}
        aria-valuenow={Math.round(at)}
        aria-valuemin={0}
        aria-valuemax={100}
        tabIndex={0}
        onPointerDown={begin("rows", i)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onDoubleClick={onReset}
        onKeyDown={onKey("rows", i)}
      />,
    );
  }
  return <>{handles}</>;
}
