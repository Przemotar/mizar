// B220 (B217 review): "seen" is marked in event listeners, never during a render.
// B241 (owner 2026-10-19: "it must stand out until I either scroll there or click the input", then
// "scroll, click or key"): a pane is seen when he scrolls in it, presses in it or types into it (the
// document listeners in paneSignalStore). Being the active pane of a focused window no longer counts
// (B98's rule is gone), nor does focus the app moves by itself.

import { installSeenListeners } from "@/stores/paneSignalStore";

let installed = false;
/** Install once per window (idempotent): the scroll / press / key listeners. */
export function installSeenTracking(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  installSeenListeners();
}
