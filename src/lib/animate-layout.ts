// T1851 card B (s850): the grid FLIP engine. One mechanism for every layout change that moves a
// pane: maximize / restore, a pane added / closed / minimized / back from the dock, a swap. The
// sidebar and the right pane opening or closing slide only the drawer (`useChromeFlip`, T1878). Spec: `results/2026-09-23-launcher-motion-audit-s850.md`
// section 3.5.
//
// First -> Last -> Invert -> Play, transform and opacity only:
//  1. First: when a layout signature changes, the component that owns it calls `captureLayout()` from
//     its render, while the DOM still shows the old layout. Rects are read BEFORE any running motion is
//     cancelled: a rect includes the running transform, so a second Ctrl+M mid-flight starts from
//     where the eye is.
//  2. React commits exactly as it always did: the grid's class changes, the flat keyed child list is
//     untouched, so no pane remounts (the T254 invariant) and each terminal fits once.
//  3. Last + Invert + Play: in a layout effect, `playLayout()` reads the new rects and animates each
//     moved element from its old box back to none. A pane that was not visible before fades in; a
//     pane that is gone just goes (exits are instant).
//
// Motion Off and OS reduced motion: nothing is measured and nothing plays (`motionEnabled()`).

import { useLayoutEffect, useRef } from "react";
import { EASE_OUT, MOTION_FAST_MS, MOTION_MOVE_MS, motionEnabled } from "./motion";

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface FlipDelta {
  dx: number;
  dy: number;
  sx: number;
  sy: number;
}

/** A restored sibling or a new pane waits this long, so it lands after the move has started. */
export const APPEAR_DELAY_MS = 55;
/** How far the right pane slides in from its edge. */
export const DRAWER_SHIFT_PX = 16;
/** Share of a big move during which the pane's content is held invisible (no stretched text). */
export const CONTENT_HOLD = 0.45;
/** A scale change above this (10 %) is big enough to stretch text visibly. */
const HOLD_SCALE = 0.1;
/** A snapshot older than this belongs to a render React threw away; it is never played. */
const SNAPSHOT_TTL_MS = 500;

const TARGETS = ".lc-grid > .lc-pane, [data-flip]";
/** T1878: the app chrome (sidebar, right pane) plays only the drawers; the panes jump to their new width. */
const CHROME_TARGETS = "[data-flip]";

/** The transform that puts an element laid out at `last` back where it was (`first`); null = it did not move. */
export function flipDelta(first: Box, last: Box): FlipDelta | null {
  if (last.width <= 0 || last.height <= 0) return null;
  const d = {
    dx: first.left - last.left,
    dy: first.top - last.top,
    sx: first.width / last.width,
    sy: first.height / last.height,
  };
  const still = Math.abs(d.dx) < 1 && Math.abs(d.dy) < 1 && Math.abs(d.sx - 1) < 0.01 && Math.abs(d.sy - 1) < 0.01;
  return still ? null : d;
}

/** A big resize: the content is held for the first part of the move. */
export function needsContentHold(d: FlipDelta): boolean {
  return Math.abs(d.sx - 1) > HOLD_SCALE || Math.abs(d.sy - 1) > HOLD_SCALE;
}

function boxOf(el: Element): Box | null {
  const r = el.getBoundingClientRect();
  // Parked panes (solo siblings, minimized) sit at left -100000 with visibility hidden.
  if (r.width <= 0 || r.height <= 0 || r.left < -50000) return null;
  if (getComputedStyle(el).visibility === "hidden") return null;
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

/** B509: the scrollers a virtualised list reads its place from (the conversation view). */
export const REMEASURE_TARGETS = ".lc-stream-view";

/** B509: a `scroll` event is what makes the list read its viewport and offset again. */
export function remeasureLists(el: Element): void {
  for (const s of Array.from(el.querySelectorAll(REMEASURE_TARGETS))) s.dispatchEvent(new Event("scroll"));
}

const running = new WeakMap<Element, Animation[]>();
/** B286: a drawer's box by its `data-flip` name, so a NEW element under the same name (the pinned
 *  sidebar replacing the hover overlay's) moves from where the old one was instead of entering. */
type Snapshot = { at: number; boxes: Map<Element, Box | null>; drawers: Map<string, Box> };
let pending: Snapshot | null = null;

function track(el: Element, a: Animation | undefined, out: Animation[]) {
  if (!a) return;
  out.push(a);
  const list = running.get(el) ?? [];
  list.push(a);
  running.set(el, list);
}

function cancelOwn(el: Element) {
  for (const a of running.get(el) ?? []) a.cancel();
  running.delete(el);
  for (const child of Array.from(el.children)) {
    for (const a of running.get(child) ?? []) a.cancel();
    running.delete(child);
  }
}

/** First: remember every tracked element's box, then stop the motion this engine started. */
export function captureLayout(root: ParentNode = document, targets: string = TARGETS): void {
  if (pending && performance.now() - pending.at < SNAPSHOT_TTL_MS) return; // already holding this frame's First
  pending = null;
  if (!motionEnabled()) return;
  const els = Array.from(root.querySelectorAll(targets));
  const boxes = new Map(els.map((el) => [el, boxOf(el)] as const)); // measured BEFORE the cancel
  const drawers = new Map<string, Box>();
  for (const [el, box] of boxes) {
    const name = el.getAttribute("data-flip");
    if (name && box) drawers.set(name, box);
  }
  els.forEach(cancelOwn);
  pending = { at: performance.now(), boxes, drawers };
}

/** Last + Invert + Play. Returns the animations it started (none when nothing was captured). */
export function playLayout(root: ParentNode = document, targets: string = TARGETS): Animation[] {
  const snap = pending;
  pending = null;
  if (!snap || performance.now() - snap.at > SNAPSHOT_TTL_MS || !motionEnabled()) return [];
  const out: Animation[] = [];
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(targets))) {
    if (typeof el.animate !== "function") continue;
    const last = boxOf(el);
    if (!last) continue; // gone or parked: exits are instant
    const drawer = el.getAttribute("data-flip");
    // B286 (owner 2026-10-22: "a moment passes before it docks"; "something white appeared"): pinning
    // from the hover overlay mounts a NEW sidebar where the overlay's stood. Entering again (opacity
    // 0, 16 px off) left a frame with neither drawn - the base showing through where the panes had
    // been. A drawer whose name was on screen moves from that box instead: in place, nothing plays.
    const first = snap.boxes.get(el) ?? (drawer && !snap.boxes.has(el) ? snap.drawers.get(drawer) ?? null : null);
    if (!first) {
      // Appears: a new pane, a sibling back from solo, a pane back from the dock, a drawer.
      if (el.hasAttribute("data-flip")) {
        // A drawer slides in from its own edge: the sidebar from the left, the right pane from the right.
        const shift = el.getAttribute("data-flip") === "sidebar" ? -DRAWER_SHIFT_PX : DRAWER_SHIFT_PX;
        track(el, el.animate(
          [{ opacity: 0, transform: `translateX(${shift}px)` }, { opacity: 1, transform: "none" }],
          { duration: MOTION_MOVE_MS, easing: EASE_OUT },
        ), out);
      } else {
        track(el, el.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: MOTION_FAST_MS,
          delay: APPEAR_DELAY_MS,
          easing: EASE_OUT,
          fill: "backwards",
        }), out);
      }
      continue;
    }
    const d = flipDelta(first, last);
    if (!d) continue;
    const move = el.animate(
      [
        { transformOrigin: "0 0", transform: `translate(${d.dx}px, ${d.dy}px) scale(${d.sx}, ${d.sy})` },
        { transformOrigin: "0 0", transform: "none" },
      ],
      { duration: MOTION_MOVE_MS, easing: EASE_OUT },
    );
    track(el, move, out);
    // B509 (report 2026-11-09-2133): a virtualised list reads its place from getBoundingClientRect,
    // which includes this scale; a pane halved in height by a new session had its list mount no row
    // under the move and nothing woke it afterwards (black until he scrolled). The end of the move
    // asks each list in the pane to read its place again, on boxes no transform distorts.
    // (a move cancelled by the next one does not finish: that one's end asks instead)
    if (move && (d.sx !== 1 || d.sy !== 1)) move.onfinish = () => remeasureLists(el);
    if (needsContentHold(d)) {
      for (const child of Array.from(el.children)) {
        if (typeof (child as HTMLElement).animate !== "function") continue;
        track(child, (child as HTMLElement).animate(
          [{ opacity: 0 }, { opacity: 0, offset: CONTENT_HOLD }, { opacity: 1 }],
          { duration: MOTION_MOVE_MS, easing: "linear" },
        ), out);
      }
      // B509: the conversation's rows are placed from boxes the scale distorts until the move ends;
      // shown earlier, the view faded in empty. It waits for the move and comes in after it.
      for (const list of Array.from(el.querySelectorAll<HTMLElement>(REMEASURE_TARGETS))) {
        if (typeof list.animate !== "function") continue;
        const total = MOTION_MOVE_MS + MOTION_FAST_MS;
        track(list, list.animate(
          [{ opacity: 0 }, { opacity: 0, offset: MOTION_MOVE_MS / total }, { opacity: 1 }],
          { duration: total, easing: "linear" },
        ), out);
      }
    }
  }
  return out;
}

/**
 * The React binding: pass the layout's signature (anything whose change moves panes). When it
 * changes, First is captured during the render (the DOM still shows the old layout) and played
 * in the layout effect after React commits. A render without a signature change costs nothing.
 */
export function useLayoutFlip(signature: string, targets: string = TARGETS): void {
  const committed = useRef(signature);
  if (committed.current !== signature) captureLayout(document, targets);
  useLayoutEffect(() => {
    if (committed.current === signature) return;
    committed.current = signature;
    playLayout(document, targets);
  }, [signature, targets]);
}

/**
 * T1878 (s851): the sidebar and the right pane opening or closing. Only the drawer itself slides in;
 * the panes jump to their new width. A pane FLIP here scaled a solo pane by ~20 % and held its content
 * invisible for 45 % of the move - every pane blinked (the Context panel in column mode is instant for
 * the same reason: the conversation re-wraps).
 */
export function useChromeFlip(signature: string): void {
  useLayoutFlip(signature, CHROME_TARGETS);
}
