// How long ago he last typed or pressed anywhere in the window: the history turns (B640) wait for a
// pause in his typing, the star nudge (B631) waits for a quiet moment. His typing is the input
// events of the box he types in (not a shortcut: no keydown listener), a press is a pointerdown.

let lastInput = -Infinity;
let listening = false;

function listen(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  const note = () => {
    lastInput = performance.now();
  };
  window.addEventListener("input", note, { capture: true, passive: true });
  window.addEventListener("pointerdown", note, { capture: true, passive: true });
}

// Listening starts when the app loads: started by the first caller instead, the first restored
// history's later turn (B640 part 3 (2)) read no typing at all, because the keys he typed before
// that history arrived went unheard, and mounted its list under his typing.
listen();

/** Milliseconds since his last typing or press (Infinity before the first). */
export function msSinceInput(): number {
  listen();
  return performance.now() - lastInput;
}
