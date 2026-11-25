// B220 (B217 review): ONE clock for every surface that ages a pane's state - the pane header, the
// left panel's session rows, the dock chips. Each used to run its own interval (750 ms / 1 s / 1 s)
// and read the time on its own, so at a turn's end the header could say "your turn" while the row
// still said "working" for up to a second. Now one interval ticks and every subscriber re-renders
// with the same `now` in the same task (React batches them into one render). The "before tick"
// hooks of the first version never found a caller and left with B269.
// B449 / B451: the tick is 1 s, aligned to the wall clock's second boundary. At 750 ms a seconds
// label read 0, 0, 1, 2, 3, 3, ... (one value held 1.5 s in every three), and every tick was a React
// commit and a main frame; aligned, every "Ns" label in every pane advances by exactly one, together,
// once a second.

import { useEffect, useState } from "react";

export const CLOCK_MS = 1000;

let now = Date.now();
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(now: number) => void>();

function tick(): void {
  now = Date.now();
  for (const l of listeners) l(now);
}

/** The next tick just after the next whole second (a chained timeout, so it never drifts off it). */
function schedule(): void {
  timer = setTimeout(() => {
    tick();
    if (timer !== null) schedule();
  }, CLOCK_MS - (Date.now() % CLOCK_MS) + 2);
}

/** The shared `now`. While nothing listens, the clock is stopped and this reads the real time. */
export function clockNow(): number {
  if (timer === null) now = Date.now();
  return now;
}

/** Listen to the ticks; the interval runs only while someone listens. */
export function subscribeClock(l: (now: number) => void): () => void {
  listeners.add(l);
  if (timer === null) schedule();
  return () => {
    listeners.delete(l);
    if (listeners.size === 0 && timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

/** The shared clock as React state; `on: false` leaves this component off the ticks. */
export function useSharedNow(on = true): number {
  const [t, setT] = useState(clockNow);
  useEffect(() => {
    if (!on) return;
    setT(clockNow());
    return subscribeClock(setT);
  }, [on]);
  return t;
}
