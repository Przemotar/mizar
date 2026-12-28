// What a press sets off must not move what is being pressed: a view that changes on a blur waits until the button is up,
// or the click it came with lands beside its target.
let down = false;
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", () => (down = true), true);
  for (const end of ["pointerup", "pointercancel"]) window.addEventListener(end, () => (down = false), true);
}

/** Runs now, or right after the click of the press under way. */
export function afterPress(run: () => void): void {
  if (!down) return run();
  const go = () => {
    for (const end of ["pointerup", "pointercancel"]) window.removeEventListener(end, go, true);
    window.setTimeout(run, 0); // the click is dispatched right after the button goes up
  };
  for (const end of ["pointerup", "pointercancel"]) window.addEventListener(end, go, true);
}
