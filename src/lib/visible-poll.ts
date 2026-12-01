// B273 (resource use at rest): a poll that rests while the window is hidden.
//
// Every pane polled on its own clock whether anyone could see it - `git status` every 10 s, the
// subagent list every 3 s, the wakeup file, the background sessions - and kept doing so with the
// window minimised. `pollWhileVisible` runs `fn` now, then every `ms` while the document is
// visible; a hidden document skips the ticks, and becoming visible again runs `fn` at once, so
// nothing on screen is ever older than it was before.
//
// Perf A: git status, the subagents and the wakeup chip left the clock for change events
// (`lib/session-change`); panes in one repository share their git status in `lib/git-status-feed`.
// I0048: "hidden" is app-hidden's (a minimized WebView2 window counts, its page never hides).

import { isAppHidden, subscribeAppHidden } from "@/lib/app-hidden";

export function pollWhileVisible(fn: () => void, ms: number): () => void {
  fn();
  const id = setInterval(() => {
    if (!isAppHidden()) fn();
  }, ms);
  const off = subscribeAppHidden((hidden) => hidden || fn());
  return () => {
    clearInterval(id);
    off();
  };
}
