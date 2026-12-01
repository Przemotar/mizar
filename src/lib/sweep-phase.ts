// B183 (6), review fix: a subagent row's sweep fades out WHERE IT IS when the row stops.
//
// The stopped row is not the working row's element: it moves from the live rows into the done
// fold (another parent), so React mounts a new <li> whose sweep band starts a fresh `lc-sig-sweep`.
// To keep the light where it was, every row's sweep runs locked to one clock: each <li> gets, once,
// when it is attached, an animation delay of minus (now mod the sweep's period). An animation that
// starts at time T with that delay shows the position of (time mod period) - the same for the
// working row and the stopped one that replaces it, so the fade begins where the light was.
// (The delay alone locks within a frame; `pinSweepStart` then removes that frame, B714.)

/** The sweep's period: `lc-sig-sweep 2s` in shell.css. */
export const SWEEP_PERIOD_MS = 2000;

/** Ref callback for a row that carries the sweep: locks its phase once, at attach. */
export function lockSweepPhase(el: HTMLElement | null): void {
  if (!el || el.style.getPropertyValue("--lc-sweep-delay")) return;
  el.style.setProperty("--lc-sweep-delay", `${-Math.round(performance.now() % SWEEP_PERIOD_MS)}ms`);
  // B714: the delay is taken at commit and the animation starts a frame later; on a slow machine
  // that frame came ~130 ms late and the light was off the clock by as much. Once it runs, its start
  // is pinned so its position is the document clock's (start = -delay: local time = clock time).
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => pinSweepStart(el));
}

/** The sweep animations under `el` start at -delay on the document timeline. */
export function pinSweepStart(el: Element): void {
  const anims = typeof el.getAnimations === "function" ? el.getAnimations({ subtree: true }) : [];
  for (const a of anims) {
    if ((a as CSSAnimation).animationName !== "lc-sig-sweep") continue;
    const delay = Number(a.effect?.getTiming().delay ?? 0);
    a.startTime = -delay;
  }
}
