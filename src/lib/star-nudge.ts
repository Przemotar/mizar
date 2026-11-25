// B631 (his pick 2026-11-24: variant 2, one quiet sidebar line):
// "Star Mizar on GitHub" asks once. It appears after 30 sent prompts AND at a quiet moment (no pane
// working or waiting for him, no typing or press for 20 s); once shown it stays (leaving it there is
// the "not now") until he clicks it (the repository opens) or its x - then never again. The count
// and the flags live in this machine's local storage only; nothing is sent anywhere.

import { useSyncExternalStore } from "react";
import { readLocalJson, writeLocalJson } from "@/lib/local-store";

export const STAR_AFTER_PROMPTS = 30;
export const STAR_QUIET_MS = 20_000;
const KEY = "claude-launcher:star-nudge";

export interface StarNudgeState {
  /** prompts he sent (counted until the line is shown) */
  sent: number;
  /** the line has appeared (it stays until done) */
  shown: boolean;
  /** clicked or dismissed: never again */
  done: boolean;
}

const EMPTY: StarNudgeState = { sent: 0, shown: false, done: false };

/** The moment as the rule reads it. */
export interface StarMoment {
  workingPanes: number;
  waitingPanes: number;
  msSinceInput: number;
}

/** Is the line on screen now? (pure) */
export function starNudgeVisible(s: StarNudgeState, m: StarMoment): boolean {
  if (s.done) return false;
  if (s.shown) return true;
  return s.sent >= STAR_AFTER_PROMPTS && m.workingPanes === 0 && m.waitingPanes === 0 && m.msSinceInput >= STAR_QUIET_MS;
}

function read(): StarNudgeState {
  const v = readLocalJson<Partial<StarNudgeState>>(KEY, EMPTY) ?? EMPTY;
  return { sent: Number(v.sent) || 0, shown: v.shown === true, done: v.done === true };
}

let state: StarNudgeState | null = null;
const listeners = new Set<() => void>();
const current = (): StarNudgeState => (state ??= typeof window === "undefined" ? EMPTY : read());

function write(next: StarNudgeState): void {
  state = next;
  writeLocalJson(KEY, next); // refused (a private window): the nudge simply asks again next start
  listeners.forEach((l) => l());
}

/** A prompt he sent (send-message.ts); nothing counts once the line was shown or ended. */
export function noteSentPrompt(): void {
  const s = current();
  if (s.done || s.shown) return;
  write({ ...s, sent: s.sent + 1 });
}

/** The line appeared: it stays from now on, across restarts, until he answers it. */
export function markStarShown(): void {
  const s = current();
  if (!s.shown && !s.done) write({ ...s, shown: true });
}

/** He clicked it or its x: never again. */
export function markStarDone(): void {
  if (!current().done) write({ ...current(), done: true });
}

/** The stored state now (for a check outside React's render). */
export const starNudgeNow = (): StarNudgeState => current();

export function useStarNudgeState(): StarNudgeState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    current,
    () => EMPTY,
  );
}
