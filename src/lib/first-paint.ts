// The main window is created hidden and shows once the page has painted (B762). Chromium gives a
// hidden window its frames; WebKit (macOS, Linux) gives it none, so two animation frames never came
// there and every start waited for the native fallback, 3 s. There the page counts as ready once it
// is mounted: the window's own background is the page's, so the frame drawn after it shows is no flash.

import { isWindowsPlatform } from "@/lib/platform-keys";

/** How often a hidden WebKit page looks whether it is mounted (timers run there, frames do not). */
const MOUNT_POLL_MS = 16;

/** Calls `ready` once: two frames after the mount, or, where a hidden window gets no frames, once
 *  `root` holds the mounted page. */
export function whenFirstPainted(root: Element, ready: () => void, framesWhenHidden = isWindowsPlatform()): void {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    ready();
  };
  requestAnimationFrame(() => requestAnimationFrame(once));
  if (framesWhenHidden) return;
  const look = () => {
    if (done) return;
    if (root.childElementCount > 0) setTimeout(once, 0);
    else setTimeout(look, MOUNT_POLL_MS);
  };
  setTimeout(look, 0);
}
