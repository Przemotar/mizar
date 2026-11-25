// B224 (owner 2026-10-18, pick C of docs/redesign/b224/SPEC.md): one pane-move gesture for every
// grid tile - a session pane and the docked raw terminal alike (s839 obs 12: one mechanism, one
// implementation to keep correct).
//
// It replaces the HTML5 drag-swap (T302b): a drag image cannot be a live, scaled pane, and WebView2
// strips custom MIME types from `dataTransfer` (the old store-id workaround). Pointer events behave
// the same on macOS and Windows.
//
//  - Start: a press on the GRIP (B213: a pane moves by its grip alone) and a move of more than 4 px,
//    in a grid of two or more panes (not solo, not a pop-out window).
//  - The card: the pane's own root element (never a clone, never a remount - T254) shrinks to 42 %
//    by `transform`, its top-left corner at pointer + (14, 16). Its grid place stays empty.
//  - Every move (rAF-throttled) asks `dropTargetAt` what a drop would do and puts it in the drag's own
//    store (`paneDragStore`); only `DropAffordance` draws it (a ghost card in a gap, or the swap
//    overlay on a pane), so a move re-renders neither the grid nor a pane. Nothing else moves.
//  - Drop: the FLIP's First is captured HERE, while the card is still drawn, then the transform is
//    cleared and the order changes - so the grid's FLIP (`useLayoutFlip`) grows the pane back from
//    the card into its new place (above its neighbours until it lands), and moves every pane that
//    shifted.
//  - Cancel (Esc, a drop on nothing, the pointer leaving the window, the window losing focus or
//    resizing, the visible panes changing): the card goes back to its place (180 ms) and the order is
//    unchanged.
//  - Motion Off / reduced motion: the card still shrinks (information, not motion); no lift, no
//    return animation, and the drop is instant (the FLIP measures nothing).

import { useCallback } from "react";
import { useTabsStore } from "@/stores/tabsStore";
import { usePaneDragStore } from "@/stores/paneDragStore";
import { dropTargetAt, type DropTarget, type PaneRect } from "./pane-drop";
import { captureLayout } from "./animate-layout";
import { EASE_OUT, MOTION_FAST_MS, MOTION_MOVE_MS, motionEnabled } from "./motion";

/** The card's size against the pane's. */
export const CARD_SCALE = 0.42;
/** The card's top-left corner sits this far below-right of the pointer, so what it points at stays visible. */
export const CARD_OFFSET = { x: 14, y: 16 } as const;
/** A press becomes a drag after this many pixels of travel (a click on the grip stays a click). */
export const DRAG_THRESHOLD_PX = 4;

/** The attribute every grid tile's root carries, so the drag finds its element and its siblings. */
export const GRID_TAB_ATTR = "data-grid-tab";
/** On the dragged root while it is a card or on its way home (shell.css § B224: shadow, above the grid). */
const DRAGGING_ATTR = "data-pane-dragging";
/** On the dropped root until its FLIP has landed: it stays above the panes it passes. */
const LANDING_ATTR = "data-pane-landing";
/** On <html> while a drag runs: no text selection, the grabbing cursor. */
const ROOT_CLASS = "lc-pane-drag-active";

export interface PaneGripProps {
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  "data-pane-grip": "";
}

/** The card's transform for a pointer, given the pane's home box. */
export function cardTransform(pointer: { x: number; y: number }, home: { left: number; top: number }): string {
  const dx = pointer.x + CARD_OFFSET.x - home.left;
  const dy = pointer.y + CARD_OFFSET.y - home.top;
  return `translate(${dx}px, ${dy}px) scale(${CARD_SCALE})`;
}

function sameTarget(a: DropTarget, b: DropTarget): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === "swap" && b.kind === "swap") return a.tabId === b.tabId;
  if (a.kind === "insert" && b.kind === "insert") return a.index === b.index && a.gap.x === b.gap.x && a.gap.top === b.gap.top;
  return false;
}

/** The visible tabs' ids in order: a change of it mid-drag invalidates every measured box. */
function visibleSig(): string {
  return useTabsStore
    .getState()
    .tabs.filter((t) => !t.minimized)
    .map((t) => t.tabId)
    .join(",");
}

/** The visible tiles' boxes in visible order (the dragged one at its home box). */
function measureVisible(): PaneRect[] {
  const els = new Map<string, HTMLElement>();
  for (const el of document.querySelectorAll<HTMLElement>(`.lc-grid > [${GRID_TAB_ATTR}]`)) els.set(el.getAttribute(GRID_TAB_ATTR)!, el);
  const out: PaneRect[] = [];
  for (const t of useTabsStore.getState().tabs) {
    if (t.minimized) continue;
    const el = els.get(t.tabId);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || r.left < -50000) continue; // parked (solo siblings)
    out.push({ tabId: t.tabId, left: r.left, top: r.top, width: r.width, height: r.height });
  }
  return out;
}

interface Drag {
  tabId: string;
  el: HTMLElement;
  grip: HTMLElement;
  pointerId: number;
  start: { x: number; y: number };
  pointer: { x: number; y: number };
  home: PaneRect | null;
  panes: PaneRect[];
  active: boolean;
  raf: number;
  cleanup: () => void;
}

let current: Drag | null = null;

function setTarget(next: DropTarget) {
  const s = usePaneDragStore.getState();
  if (!sameTarget(s.target, next)) s.setTarget(next);
}

function activate(d: Drag) {
  d.active = true;
  // A FLIP or a return still running would fight the card (scripted animations only: the pane's own
  // CSS animations, B217's glow, are not ours to stop).
  for (const a of d.el.getAnimations?.() ?? []) {
    if (typeof CSSAnimation !== "undefined" && (a instanceof CSSAnimation || a instanceof CSSTransition)) continue;
    a.cancel();
  }
  d.el.removeAttribute(LANDING_ATTR);
  d.panes = measureVisible();
  d.home = d.panes.find((p) => p.tabId === d.tabId) ?? null;
  if (!d.home) {
    const r = d.el.getBoundingClientRect();
    d.home = { tabId: d.tabId, left: r.left, top: r.top, width: r.width, height: r.height };
  }
  window.getSelection?.()?.removeAllRanges(); // a selection begun by the press would drag along
  d.el.setAttribute(DRAGGING_ATTR, "");
  d.el.style.transformOrigin = "0 0";
  d.el.style.transform = cardTransform(d.pointer, d.home);
  if (motionEnabled() && typeof d.el.animate === "function") {
    // One keyframe: the end is the inline transform, so the lift follows the pointer as it shrinks.
    const from = `translate(${d.pointer.x - d.start.x}px, ${d.pointer.y - d.start.y}px) scale(1)`;
    d.el.animate([{ transform: from }], { duration: MOTION_FAST_MS, easing: EASE_OUT });
  }
  document.documentElement.classList.add(ROOT_CLASS);
  usePaneDragStore.getState().setDragging(d.tabId);
}

function frame() {
  const d = current;
  if (!d) return;
  d.raf = 0;
  if (!d.active || !d.home) return;
  d.el.style.transform = cardTransform(d.pointer, d.home);
  setTarget(dropTargetAt(d.pointer, d.panes, d.tabId));
}

function finish(d: Drag) {
  d.cleanup();
  if (d.raf) cancelAnimationFrame(d.raf);
  try {
    if (d.grip.hasPointerCapture?.(d.pointerId)) d.grip.releasePointerCapture(d.pointerId);
  } catch {
    // the capture is gone with the element
  }
  document.documentElement.classList.remove(ROOT_CLASS);
  current = null;
  const store = usePaneDragStore.getState();
  store.setTarget(null);
  store.setDragging(null);
}

/** Esc, a drop on nothing, the pointer out of the window: the card goes home, the order stays. */
export function cancelPaneDrag(): void {
  const d = current;
  if (!d) return;
  finish(d);
  if (!d.active) return;
  const from = d.el.style.transform;
  d.el.style.transform = "";
  d.el.style.transformOrigin = "";
  if (motionEnabled() && typeof d.el.animate === "function" && from) {
    const back = d.el.animate(
      [{ transformOrigin: "0 0", transform: from }, { transformOrigin: "0 0", transform: "none" }],
      { duration: MOTION_MOVE_MS, easing: EASE_OUT },
    );
    // The return ends (or a new grab cancels it) after this drag is over: never strip the mark
    // from a NEW card of the same pane.
    const done = () => {
      if (current?.el !== d.el) d.el.removeAttribute(DRAGGING_ATTR);
    };
    back.onfinish = done;
    back.oncancel = done;
  } else {
    d.el.removeAttribute(DRAGGING_ATTR);
  }
}

/** Keep the dropped pane above the others until the grid's FLIP has carried it home. */
function markLanding(el: HTMLElement) {
  el.setAttribute(LANDING_ATTR, "");
  const clear = () => {
    if (current?.el !== el) el.removeAttribute(LANDING_ATTR);
  };
  // The FLIP starts in React's layout effect right after this and runs MOTION_MOVE_MS. (Not the
  // element's animations' `finished`: a looping CSS animation on the pane - B217's glow - never ends.)
  if (!motionEnabled()) clear();
  else window.setTimeout(clear, MOTION_MOVE_MS + 60);
}

function drop() {
  const d = current;
  if (!d) return;
  if (!d.active || !d.home) {
    finish(d); // a click on the grip, not a drag
    return;
  }
  const target = dropTargetAt(d.pointer, d.panes, d.tabId);
  if (!target) {
    cancelPaneDrag();
    return;
  }
  finish(d);
  // First, with the card still drawn (the FLIP reads rects including the running transform), then
  // the card is cleared in the same frame the order changes: the render's own capture sees a fresh
  // snapshot and keeps this one.
  captureLayout();
  d.el.style.transform = "";
  d.el.style.transformOrigin = "";
  d.el.removeAttribute(DRAGGING_ATTR);
  markLanding(d.el);
  const store = useTabsStore.getState();
  if (target.kind === "insert") store.moveTab(d.tabId, target.index);
  else store.swapTabs(d.tabId, target.tabId);
}

export function startPaneDrag(e: React.PointerEvent<HTMLElement>, tabId: string): void {
  if (e.button !== 0) return;
  if (current) cancelPaneDrag(); // a new press: the release of the last one never reached us
  const grip = e.currentTarget;
  const el = grip.closest<HTMLElement>(`[${GRID_TAB_ATTR}]`);
  // Only a tile of the grid moves, and only with somewhere to go: not while one pane fills it
  // (solo, or the only visible pane) and not in a pop-out window.
  const grid = el?.parentElement;
  if (!el || !grid?.classList.contains("lc-grid") || grid.classList.contains("lc-grid-solo")) return;
  const sig = visibleSig();
  if (sig.split(",").filter(Boolean).length < 2) return;
  const onMove = (ev: PointerEvent) => {
    const d = current;
    if (!d || ev.pointerId !== d.pointerId) return;
    d.pointer = { x: ev.clientX, y: ev.clientY };
    // The pointer out of the window cancels (with a capture the moves keep coming from outside), and
    // so does a move with no button down (a release we never saw, outside the window).
    const out = ev.clientX < 0 || ev.clientY < 0 || ev.clientX > window.innerWidth || ev.clientY > window.innerHeight;
    if (out || ev.buttons === 0) {
      cancelPaneDrag();
      return;
    }
    if (!d.active) {
      if (Math.hypot(ev.clientX - d.start.x, ev.clientY - d.start.y) <= DRAG_THRESHOLD_PX) return;
      activate(d);
    }
    ev.preventDefault();
    if (!d.raf) d.raf = requestAnimationFrame(frame);
  };
  const onUp = (ev: PointerEvent) => {
    if (!current || ev.pointerId !== current.pointerId) return;
    current.pointer = { x: ev.clientX, y: ev.clientY };
    drop();
  };
  const onCancel = () => cancelPaneDrag();
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape" || !current?.active) return;
    // Esc belongs to the drag here, not to the pane under it (it would interrupt the session).
    ev.preventDefault();
    ev.stopImmediatePropagation();
    cancelPaneDrag();
  };
  // The measured boxes are only good for the grid they were measured in.
  const unsubscribe = useTabsStore.subscribe((s, prev) => {
    if (s.tabs !== prev.tabs && visibleSig() !== sig) cancelPaneDrag();
  });
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("blur", onCancel);
  window.addEventListener("resize", onCancel);
  window.addEventListener("keydown", onKey, true);
  current = {
    tabId,
    el,
    grip,
    pointerId: e.pointerId,
    start: { x: e.clientX, y: e.clientY },
    pointer: { x: e.clientX, y: e.clientY },
    home: null,
    panes: [],
    active: false,
    raf: 0,
    cleanup: () => {
      unsubscribe();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onCancel);
      window.removeEventListener("resize", onCancel);
      window.removeEventListener("keydown", onKey, true);
    },
  };
  try {
    grip.setPointerCapture?.(e.pointerId);
  } catch {
    // jsdom and some webviews: the window listeners still see the moves
  }
}

/** The ghost card's width in a gap, and its height against the row's panes. */
export const GHOST_W = 18;
export const GHOST_H_SHARE = 0.62;

/**
 * Where the drop affordance sits inside the grid (its padding box): the ghost card centred on the
 * gap line and on the row, or the swap overlay over the target pane. `DropAffordance` reads it from
 * the DOM during its render, like the FLIP's First (the target changes only between pointer frames).
 */
export function dropAffordanceBox(
  target: DropTarget,
  grid: HTMLElement | null,
): { left: number; top: number; width: number; height: number } | null {
  if (!target || !grid) return null;
  const g = grid.getBoundingClientRect();
  if (target.kind === "insert") {
    const height = target.gap.height * GHOST_H_SHARE;
    // A row's outer edge has no gap: the ghost stays inside the grid, against the edge.
    const left = Math.max(0, Math.min(g.width - GHOST_W, target.gap.x - g.left - GHOST_W / 2));
    return { left, top: target.gap.top - g.top + (target.gap.height - height) / 2, width: GHOST_W, height };
  }
  const el = Array.from(grid.children).find((c) => c.getAttribute(GRID_TAB_ATTR) === target.tabId);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { left: r.left - g.left, top: r.top - g.top, width: r.width, height: r.height };
}

/** The grip's props for a tile (spread on the grip element only - B213). */
export function usePaneDrag(tabId: string): { gripProps: PaneGripProps } {
  const onPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => startPaneDrag(e, tabId), [tabId]);
  return { gripProps: { onPointerDown, "data-pane-grip": "" } };
}
