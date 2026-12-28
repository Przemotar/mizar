// B103 (4): minimizing sends the pane to its dock chip. B183 (14): restoring flies it back.
//
// The pane itself never moves - a minimized pane stays mounted, parked off-screen (T1828, the
// no-remount rule) - so the flight is a GHOST: a plain box at the pane's rect that shrinks into the
// chip's rect and fades, while the chip settles in after it. Web Animations, so it asks
// `motionEnabled()` first (the blanket CSS rule does not reach `element.animate`).

import { useTabsStore } from "@/stores/tabsStore";
import { EASE_OUT, MOTION_GLIDE_MS, motionEnabled } from "@/lib/motion";

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The transform that lays a box at `from` (origin top-left) over `to`. */
export function flightTransform(from: Box, to: Box): string {
  const sx = from.width > 0 ? to.width / from.width : 1;
  const sy = from.height > 0 ? to.height / from.height : 1;
  return `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${sx}, ${sy})`;
}

const attr = (v: string) => v.replace(/["\\]/g, "\\$&");
const paneEl = (tabId: string) => document.querySelector<HTMLElement>(`[data-pane-tab="${attr(tabId)}"]`);
/** Where a minimized pane waits: its dock chip, or its row in the left panel when that is on screen. */
const chipEl = (tabId: string) => document.querySelector<HTMLElement>(`[data-dock-tab="${attr(tabId)}"], .lc-row[data-row="${attr(tabId)}"]`);

/** Minimize a pane; with motion on, a ghost of it flies into its dock chip. */
export function minimizeToDock(tabId: string): void {
  const from = motionEnabled() ? paneEl(tabId)?.getBoundingClientRect() : undefined;
  useTabsStore.getState().minimizeTab(tabId);
  if (!from || from.width === 0) return;
  // Two frames: the dock renders the chip, then lays it out.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const chip = chipEl(tabId);
      if (!chip) return;
      const to = chip.getBoundingClientRect();
      const ghost = document.createElement("div");
      ghost.className = "lc-dock-ghost";
      ghost.setAttribute("aria-hidden", "true");
      ghost.dataset.testid = "dock-ghost";
      Object.assign(ghost.style, {
        left: `${from.left}px`,
        top: `${from.top}px`,
        width: `${from.width}px`,
        height: `${from.height}px`,
      });
      document.body.appendChild(ghost);
      const flight = ghost.animate(
        [
          { transform: "none", opacity: 0.85 },
          { transform: flightTransform(from, to), opacity: 0.2 },
        ],
        { duration: MOTION_GLIDE_MS + 60, easing: EASE_OUT },
      );
      const done = () => ghost.remove();
      flight.onfinish = done;
      flight.oncancel = done;
      chip.animate(
        [
          { transform: "scale(0.8)", opacity: 0 },
          { transform: "scale(1.06)", opacity: 1, offset: 0.7 },
          { transform: "none", opacity: 1 },
        ],
        { duration: MOTION_GLIDE_MS, delay: MOTION_GLIDE_MS - 40, easing: EASE_OUT, fill: "backwards" },
      );
    }),
  );
}

// B183 (14): one restore ghost per pane - a second click on the chip mid-flight replaces it.
const restoreGhosts = new Map<string, HTMLElement>();

/**
 * Restore a minimized pane from the dock; with motion on, the reverse of the minimize flight: a ghost
 * at the chip grows to the pane's new slot (B133: the last one) and fades as the pane fades in under
 * it (300 ms, like the minimize flight). A pane that is not minimized is only focused (no ghost).
 */
export function restoreFromDock(tabId: string): void {
  const minimized = useTabsStore.getState().tabs.some((t) => t.tabId === tabId && t.minimized);
  const from = minimized && motionEnabled() ? chipEl(tabId)?.getBoundingClientRect() : undefined;
  useTabsStore.getState().restoreTab(tabId);
  if (!from || from.width === 0) return;
  // Two frames: the grid places the pane in its slot, then lays it out.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const to = paneEl(tabId)?.getBoundingClientRect();
      if (!to || to.width === 0) return;
      restoreGhosts.get(tabId)?.remove();
      const ghost = document.createElement("div");
      ghost.className = "lc-dock-ghost";
      ghost.setAttribute("aria-hidden", "true");
      ghost.dataset.testid = "dock-ghost-restore";
      Object.assign(ghost.style, {
        left: `${to.left}px`,
        top: `${to.top}px`,
        width: `${to.width}px`,
        height: `${to.height}px`,
      });
      document.body.appendChild(ghost);
      restoreGhosts.set(tabId, ghost);
      const flight = ghost.animate(
        [
          { transform: flightTransform(to, from), opacity: 0.9 },
          { transform: "none", opacity: 0.75, offset: 0.8 },
          { transform: "none", opacity: 0 },
        ],
        { duration: MOTION_GLIDE_MS + 60, easing: EASE_OUT },
      );
      const done = () => {
        ghost.remove();
        if (restoreGhosts.get(tabId) === ghost) restoreGhosts.delete(tabId);
      };
      flight.onfinish = done;
      flight.oncancel = done;
    }),
  );
}
