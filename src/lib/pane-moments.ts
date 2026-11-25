// B183 batch 1 (docs/redesign/b183/SPEC.md items 1-3): the pane's one-shot moments, decided here so
// every rule is a unit test. PaneShell (use-pane-moments) turns them into attributes on the pane
// root; shell.css (the "B183 batch 1" block at its end) draws them.
//
//  1. landing light - a neutral edge light when focus JUMPS to a pane (keyboard, palette, a
//     notification, a sidebar row) or a pane arrives (new / restored); a mouse click into a pane
//     gets none (it never calls tabsStore.landOn). A pane that is warm, or melting, shows only that.
//  2. turn end - the working loops (header band, tint, breathing light) cross-fade out over 180 ms
//     when `data-attn` leaves "working"; an interrupt (Esc) stays a cut; a new turn cancels it.
//  3. melt - a warm pane fades to plain over 240 ms when HE picks it up (it becomes the pane he is
//     in); a pane that turns plain any other way (answered elsewhere) drops at once, as before.
//
// All three are live changes only: each starts from a TRANSITION between two renders, never from a
// mount. Under Motion Off / reduced motion none of them starts (the blanket CSS rule covers the
// rest).

import type { AttentionKind } from "@/lib/attention-state";
import type { Warmth, WarmKind } from "@/lib/pane-warmth";
import { MOTION_GLIDE_MS, MOTION_MOVE_MS } from "@/lib/motion";

/** Item 1: in 120 ms, out 480 ms. */
export const LAND_MS = 600;
/** Item 2: the loops' cross-fade, in step with the warm arrival's 180 ms fade-in. */
export const TURN_END_FADE_MS = MOTION_MOVE_MS;
/** Item 3. */
export const MELT_MS = MOTION_GLIDE_MS;
/** A turn that ends this soon after an Esc to its session was interrupted: a cut, no fade. */
export const INTERRUPT_CUT_MS = 10_000;

/** Item 2: does this change of the pane's attention end a turn with the cross-fade? */
export function turnEndFades(prev: AttentionKind, next: AttentionKind, interruptedAt: number, now: number, motion: boolean): boolean {
  if (!motion || prev !== "working" || next === "working") return false;
  return !(interruptedAt > 0 && now - interruptedAt < INTERRUPT_CUT_MS);
}

/** What a melting pane keeps drawing while it fades: the warmth it had. */
export interface Melt {
  kind: WarmKind;
  settle: number;
}

/** Item 3: does this change of the pane's warmth melt? Only warm -> plain while he is in the pane
 *  (the active pane of a focused window: he clicked in, jumped to it, or came back to the window). */
export function meltOnPickUp(prev: Warmth, next: Warmth, here: boolean, motion: boolean): Melt | null {
  if (!motion || !prev.phase || !prev.kind || next.phase) return null;
  // B241: "your turn" ends only by the maintainer's pick-up in that pane (a scroll, press or key), which can land
  // a moment before the pane becomes the active one; a question still melts only where he is
  if (prev.kind === "question" && !here) return null;
  return { kind: prev.kind, settle: prev.settle };
}

/** Item 1: which face of the landing light the pane root carries (`data-land`), or none. Two faces
 *  ("a" / "b", two keyframe names) so a second jump to the same pane replays the light. */
export function landingFace(arrived: boolean, seq: number, warmOrMelting: boolean, motion = true): "a" | "b" | undefined {
  if (!motion || !arrived || warmOrMelting) return undefined;
  return seq % 2 === 0 ? "a" : "b";
}

// Esc interrupts, by session (use-stream-listeners dispatches "lc-interrupt-sent"). Module level, so
// the render that sees the turn end reads it without a ref.
const interrupts = new Map<string, number>();
export function noteInterrupt(sessionId: string, at: number): void {
  interrupts.set(sessionId, at);
}
export function interruptedAt(sessionId: string | undefined): number {
  return sessionId ? (interrupts.get(sessionId) ?? 0) : 0;
}
