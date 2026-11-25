// B183 (6), review fix: a subagent row's sweep fades out WHERE IT IS when the row stops.
//
// The stopped row is not the working row's element: it moves from the live rows into the done
// fold (another parent), so React mounts a new <li> whose sweep band starts a fresh `lc-sig-sweep`.
// To keep the light where it was, every row's sweep runs locked to one clock: each <li> gets, once,
// when it is attached, an animation delay of minus (now mod the sweep's period). An animation that
// starts at time T with that delay shows the position of (time mod period) - the same for the
// working row and the stopped one that replaces it, so the fade begins where the light was.
// (The lock is within a frame: the delay is taken at commit, the animation starts on the next one.)

/** The sweep's period: `lc-sig-sweep 2s` in shell.css. */
export const SWEEP_PERIOD_MS = 2000;

/** Ref callback for a row that carries the sweep: locks its phase once, at attach. */
export function lockSweepPhase(el: HTMLElement | null): void {
  if (!el || el.style.getPropertyValue("--lc-sweep-delay")) return;
  el.style.setProperty("--lc-sweep-delay", `${-Math.round(performance.now() % SWEEP_PERIOD_MS)}ms`);
}
