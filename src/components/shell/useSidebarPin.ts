// B155 (A4, owner 2026-10-13): the sidebar's two modes and the hover overlay.
//  - pinned: a 260 px column; hidden (Cmd/Ctrl+B, the toggle): the grid takes the whole window;
//  - below 1200 px the sidebar unpins itself; a by-hand pin there is kept until the window grows
//    past 1200 px (lib/sidebar-pin.ts, the pure rule);
//  - hidden, hovering the sidebar toggle (next to the traffic lights) slides the sidebar in OVER the
//    panes after 120 ms (B175); it closes 120 ms after the pointer leaves (B286), never while a menu,
//    popover, dialog or text field inside it is open; Esc closes it; the toggle or Cmd/Ctrl+B pins it.
//    B176 (owner 2026-10-13): no left-edge zone - it fought the window's resize edge and opened by
//    accident.
//  - B286 (owner 2026-10-22: "it does not disappear at once"; "a moment passes before it docks"): the
//    close waits 120 ms, not 300 - still enough to cross from the toggle into the overlay (the toggle
//    sits on top of the overlay, so the crossing is one step); pinning from the open overlay docks in
//    place - the column takes the overlay's box with no second slide-in (lib/animate-layout.ts).

import { useCallback, useEffect, useRef, useState } from "react";
import { useTabsStore } from "@/stores/tabsStore";
import { resizePin, sidebarPinned, togglePin, type PinState } from "@/lib/sidebar-pin";

export const PEEK_OPEN_MS = 120;
export const PEEK_CLOSE_MS = 120;

/** Something inside the overlay (or opened from it) holds it open. */
export function peekHeld(root: HTMLElement | null): boolean {
  if (typeof document === "undefined") return false;
  if (document.querySelector("[data-sidebar-popover], [data-radix-popper-content-wrapper], [role='dialog'], [role='alertdialog'], [data-testid='project-row-menu']")) return true;
  const a = document.activeElement;
  if (root && a && root.contains(a) && (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a instanceof HTMLSelectElement)) return true;
  return false;
}

export function useSidebarPin(windowWidth: number) {
  const userHidden = useTabsStore((s) => s.sidebarCollapsed);
  const [narrowPin, setNarrowPin] = useState(false);
  const state: PinState = { userHidden, narrowPin };
  const pinned = sidebarPinned(state, windowWidth);

  // the window grew past the line: forget the by-hand narrow pin
  useEffect(() => {
    const next = resizePin({ userHidden, narrowPin }, windowWidth);
    if (next.narrowPin !== narrowPin) setNarrowPin(next.narrowPin);
  }, [windowWidth, userHidden, narrowPin]);

  const [peek, setPeek] = useState(false);
  const peekRef = useRef<HTMLDivElement | null>(null);
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const clearTimers = () => {
    if (openTimer.current !== null) window.clearTimeout(openTimer.current);
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
  };

  // B175 fix: hiding the sidebar with a click leaves the pointer ON the toggle, and its hover would
  // slide the sidebar straight back. After a toggle the hover is ignored until the pointer has been
  // somewhere other than a sidebar toggle.
  const suppressHover = useRef(false);
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!suppressHover.current) return;
      const t = e.target instanceof Element ? e.target : null;
      if (!t?.closest("[data-testid='sidebar-toggle']")) suppressHover.current = false;
    };
    window.addEventListener("pointermove", onMove, true);
    return () => window.removeEventListener("pointermove", onMove, true);
  }, []);

  const toggle = useCallback(() => {
    suppressHover.current = true;
    const cur: PinState = { userHidden: useTabsStore.getState().sidebarCollapsed, narrowPin };
    const next = togglePin(cur, window.innerWidth || windowWidth);
    if (next.userHidden !== cur.userHidden) useTabsStore.getState().toggleSidebar();
    setNarrowPin(next.narrowPin);
    clearTimers();
    setPeek(false);
  }, [narrowPin, windowWidth]);

  /** The pointer is on the hidden sidebar's toggle. */
  const peekStart = useCallback(() => {
    if (suppressHover.current) return;
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
    if (openTimer.current !== null) return;
    openTimer.current = window.setTimeout(() => {
      openTimer.current = null;
      setPeek(true);
    }, PEEK_OPEN_MS);
  }, []);
  const overlayEnter = useCallback(() => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);
  const overlayLeave = useCallback(() => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    const tryClose = () => {
      if (peekHeld(peekRef.current)) {
        closeTimer.current = window.setTimeout(tryClose, PEEK_CLOSE_MS);
        return;
      }
      closeTimer.current = null;
      setPeek(false);
    };
    closeTimer.current = window.setTimeout(tryClose, PEEK_CLOSE_MS);
  }, []);

  /** The pointer left the toggle: a pending open is dropped; an open overlay starts its close (the
   *  pointer entering the overlay cancels it) - leaving the toggle away from the overlay (up, out
   *  of the window) must not leave it open. */
  const peekCancel = useCallback(() => {
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current);
      openTimer.current = null;
      return;
    }
    overlayLeave();
  }, [overlayLeave]);

  // Esc closes the overlay (a menu or dialog inside takes its own Esc first).
  useEffect(() => {
    if (!peek) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || peekHeld(null)) return;
      clearTimers();
      // the pointer may still rest on the toggle: its hover must not slide the sidebar straight back
      suppressHover.current = true;
      setPeek(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [peek]);

  // pinned again (the toggle, Cmd+B, a wide window): no overlay
  useEffect(() => {
    if (pinned) {
      clearTimers();
      setPeek(false);
    }
  }, [pinned]);
  useEffect(() => () => clearTimers(), []);

  return { pinned, peek: peek && !pinned, peekRef, toggle, peekStart, peekCancel, overlayEnter, overlayLeave };
}
