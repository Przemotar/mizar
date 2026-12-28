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
  const mark = row?.querySelector(".lc-ask-tick") ?? row?.querySelector(".lc-ask-key");
  if (!(mark instanceof HTMLElement) || typeof mark.animate !== "function") return false;
  mark.animate(POP, { duration: MOTION_MOVE_MS, easing: EASE_OUT });
  return true;
}

// The answer given in this window, by its question: the conversation shows it before Claude Code writes the result down,
// and the words fly there from the row they were picked in.
const FLIES_MS = 4000;
const given = new Map<string, { answer: string; from: DOMRect | null; at: number }>();

/** `row`: the picked row's words, for the flight; none for an answer that was typed or ticked. */
export function noteAnswer(question: string, answer: string, row: Element | null = null): void {
  given.set(question, { answer, from: row?.getBoundingClientRect() ?? null, at: Date.now() });
}

export const answerGiven = (question: string): string | null => given.get(question)?.answer ?? null;

/** Play the picked words into their place in the conversation, once and only right after the pick. */
export function landAnswer(el: HTMLElement | null, question: string): void {
  const g = given.get(question);
  if (!el || !g?.from || Date.now() - g.at > FLIES_MS || !motionEnabled()) return;
  const from = g.from;
  g.from = null;
  // the card goes and the list settles in the same frame: the place is known in the next one
  requestAnimationFrame(() => {
    const to = el.getBoundingClientRect();
    if (!to.width || typeof el.animate !== "function") return;
    el.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: "none" }], { duration: MOTION_MOVE_MS, easing: EASE_OUT });
  });
}
