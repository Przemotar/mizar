// B183 (17): a surface that mounts when he opens it (the subagent viewer, the files drawer) plays its
// enter only when it mounted right after a press - a click or a key. The same surface mounting
// again for another reason (the pane remounted, a window reload with it open) shows at once: "live,
// not mounted". The pattern of ui/Reveal.tsx, for any press rather than a disclosure button.
import { useState } from "react";
import { motionEnabled } from "@/lib/motion";

const INTENT_MS = 400;
let lastPress = -Infinity;
let listening = false;

function listen(): void {
  if (listening || typeof document === "undefined") return;
  listening = true;
  const mark = () => {
    lastPress = performance.now();
  };
  document.addEventListener("pointerdown", mark, true);
  document.addEventListener("keydown", mark, true);
}
listen();

/** True when this component mounted within a moment of a press (and motion is on). Decided once. */
export function useOpenedByHand(): boolean {
  const [byHand] = useState(() => motionEnabled() && performance.now() - lastPress < INTENT_MS);
  return byHand;
}

/** Tests: forget the last press. */
export function __resetOpenedByHand(): void {
  lastPress = -Infinity;
}
