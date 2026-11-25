// B103 (7): a body that opens grows to its height instead of appearing at full size.
//
// The 0fr -> 1fr grid-rows trick (`.lc-collapse`, T328) as an ENTER keyframe: the body mounts when
// its row opens, so there is no closed state to transition from. The inner box clips only while
// the reveal runs (`is-done` lets popovers and focus rings out again). Closing stays instant, as
// the motion spec has it for exits. Motion Off / reduced motion: the blanket rule shortens the
// keyframe to nothing and `animationend` still lands.
//
// Only a body HE opened grows. The list is virtualized, so a row that is already open mounts again
// every time it scrolls back into view - growing then would be motion while reading. A body grows
// when it mounts right after a press on a disclosure button (`[aria-expanded]`), which is what
// opening one by hand is, by mouse or by keyboard.

import { useState, type ReactNode } from "react";

const INTENT_MS = 400;
let lastDisclosurePress = -Infinity;
let listening = false;

function listen(): void {
  if (listening || typeof document === "undefined") return;
  listening = true;
  document.addEventListener(
    "click",
    (e) => {
      const t = e.target as Element | null;
      if (t?.closest?.("[aria-expanded]")) lastDisclosurePress = performance.now();
    },
    true,
  );
}
listen();

export function Reveal({ children }: { children: ReactNode }) {
  const [grows] = useState(() => performance.now() - lastDisclosurePress < INTENT_MS);
  const [done, setDone] = useState(!grows);
  return (
    <div
      className={`lc-reveal${grows ? " is-growing" : ""}${done ? " is-done" : ""}`}
      data-testid="reveal"
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) setDone(true);
      }}
    >
      <div className="lc-reveal-inner">{children}</div>
    </div>
  );
}
