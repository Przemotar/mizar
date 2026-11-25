// B259 (owner pick 2026-10-21, "opcja B"): the working band runs on one clock for the whole window,
// as a wave in reading order - a pane 0.35 s later per grid column to its left and 0.2 s later per
// row above it; a sidebar row 0.2 s later per row from the top. A CSS animation starts when its pane
// starts working, so on its own each band had its own phase; here every band's `startTime` is set on
// the document timeline to its place in the wave. A band that starts mid-wave joins it where it is.
// SPEC: docs/redesign/b259/SPEC.md.

import { APP_HIDDEN_ATTR, subscribeAppHidden } from "@/lib/app-hidden";

export const SWEEP_NAME = "lc-b217-sweep";
export const SWEEP_COL_MS = 350;
export const SWEEP_ROW_MS = 200;

/** Index of each value among the distinct values (within `tol` px), smallest first. */
function ranks(values: number[], tol = 4): number[] {
  const distinct: number[] = [];
  for (const v of [...values].sort((a, b) => a - b)) if (!distinct.length || v - distinct[distinct.length - 1]! > tol) distinct.push(v);
  return values.map((v) => distinct.findIndex((d) => Math.abs(v - d) <= tol));
}

/** The wave offset (ms) of each pane from its top-left corner on screen. */
export function paneOffsets(rects: { x: number; y: number }[]): number[] {
  const cols = ranks(rects.map((r) => r.x));
  const rows = ranks(rects.map((r) => r.y));
  return rects.map((_, i) => cols[i]! * SWEEP_COL_MS + rows[i]! * SWEEP_ROW_MS);
}

type SweepAnimation = Animation & { animationName?: string };

/** Put every running band on the wave. Returns how many were moved. */
export function syncSweeps(doc: Document = document): number {
  if (typeof doc.getAnimations !== "function") return 0;
  // B443: a minimized window pauses the bands (app-hidden.ts); a start time set now would start a
  // paused band again. The restore syncs them.
  if (doc.documentElement.hasAttribute(APP_HIDDEN_ATTR)) return 0;
  const offsets = new Map<Element, number>();
  // the panes on screen: a minimized pane and solo's parked siblings sit off screen and take no place
  const solo = doc.querySelector(".lc-grid.lc-grid-solo") !== null;
  const panes = [...doc.querySelectorAll(".lc-grid > .lc-pane")].filter(
    (p) => !p.hasAttribute("data-minimized") && (!solo || p.hasAttribute("data-solo")),
  );
  const off = paneOffsets(panes.map((p) => p.getBoundingClientRect()).map((r) => ({ x: r.left, y: r.top })));
  panes.forEach((p, i) => {
    const sweep = p.querySelector(".lc-pane-sweep");
    if (sweep) offsets.set(sweep, off[i]!);
  });
  [...doc.querySelectorAll(".lc-sidebar .lc-sb-session")].forEach((row, i) => offsets.set(row, i * SWEEP_ROW_MS));
  let moved = 0;
  for (const a of doc.getAnimations() as SweepAnimation[]) {
    if (a.animationName !== SWEEP_NAME) continue;
    const target = (a.effect as KeyframeEffect | null)?.target;
    const at = target ? offsets.get(target) : undefined;
    if (at === undefined || a.startTime === at) continue;
    a.startTime = at;
    moved++;
  }
  return moved;
}

/** Keep the wave: a band that starts, a window that resizes (a pane that moves: GridLayout calls
 *  `syncSweeps` after its layout settles). Returns the cleanup. */
export function watchSweeps(doc: Document = document): () => void {
  let raf = 0;
  const later = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      syncSweeps(doc);
    });
  };
  const onStart = (e: AnimationEvent) => {
    if (e.animationName === SWEEP_NAME) later();
  };
  doc.addEventListener("animationstart", onStart);
  const win = doc.defaultView;
  win?.addEventListener("resize", later);
  // B443: back from minimized, the bands resumed together but off the wave's clock: one sync
  const offHidden = subscribeAppHidden((hidden) => {
    if (!hidden) later();
  });
  later();
  return () => {
    offHidden();
    doc.removeEventListener("animationstart", onStart);
    win?.removeEventListener("resize", later);
    if (raf) cancelAnimationFrame(raf);
  };
}
