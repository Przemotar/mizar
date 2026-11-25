// B183 (7): an answer lands (docs/redesign/b183/SPEC.md, P6). At his press the picked option's mark
// pops (180 ms) and the card holds that long before the answer's keys go, so the pop is seen; then the
// card goes and the composer rises back in (PaneInput, `.lc-b183-back`). Only on his press, so the
// "live, not mounted" rule holds by itself; Motion Off / reduced motion: no pop and no hold.
//
// The pop is a Web Animation on the mark (the blanket Motion Off rule does not reach those, so
// `motionEnabled()` is asked first): transform only, nothing that moves the card's layout.
import { EASE_OUT, MOTION_MOVE_MS, motionEnabled } from "@/lib/motion";

/** How long the card holds after the press, so the pop is seen before the card goes. */
export const PICK_HOLD_MS = MOTION_MOVE_MS;

const POP: Keyframe[] = [
  { transform: "scale(0.6)" },
  { transform: "scale(1.25)", offset: 0.65 },
  { transform: "none" },
];

/** The element that wraps one session's question card (TuiCards sets the attribute). */
export function pickScope(sessionId: string): Element | null {
  if (typeof document === "undefined") return null;
  const esc = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(sessionId) : sessionId.replace(/["\\]/g, "\\$&");
  return document.querySelector(`[data-auq-scope="${esc}"]`);
}

/**
 * Pop the mark of option `index` (its checkbox, or its number when a single-choice row has none).
 * Returns whether it played - false under Motion Off, or when the row is not on screen.
 */
export function popPickedMark(scope: ParentNode | null, index: number): boolean {
  if (!scope || !motionEnabled()) return false;
  const row = scope.querySelector(`[data-testid="pty-auq-option"][data-auq-index="${index}"]`);
  const mark = row?.querySelector(".lc-auq-mark") ?? row?.querySelector(".lc-auq-index");
  if (!(mark instanceof HTMLElement) || typeof mark.animate !== "function") return false;
  mark.animate(POP, { duration: MOTION_MOVE_MS, easing: EASE_OUT });
  return true;
}
