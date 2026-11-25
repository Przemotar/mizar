// B273 (resource use at rest): a poll that rests while the window is hidden.
//
// Every pane polled on its own clock whether anyone could see it - `git status` every 10 s, the
// subagent list every 3 s, the wakeup file, the background sessions - and kept doing so with the
// window minimised. `pollWhileVisible` runs `fn` now, then every `ms` while the document is
// visible; a hidden document skips the ticks, and becoming visible again runs `fn` at once, so
// nothing on screen is ever older than it was before.
//
// `sharedByKey` lets panes that ask the same question at the same moment share one answer (four
// panes in one repository started four `git status` processes per tick).

export function pollWhileVisible(fn: () => void, ms: number): () => void {
  const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
  fn();
  const id = setInterval(() => {
    if (!hidden()) fn();
  }, ms);
  const onVisibility = () => {
    if (!hidden()) fn();
  };
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
  return () => {
    clearInterval(id);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
  };
}

const inFlight = new Map<string, { at: number; promise: Promise<unknown> }>();

/**
 * One call per `key` within `windowMs`: a second caller in that window gets the first caller's
 * promise (resolved or still pending). A rejected call is forgotten at once, so the next caller
 * asks again.
 */
export function sharedByKey<T>(key: string, windowMs: number, call: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = inFlight.get(key);
  if (hit && now - hit.at < windowMs) return hit.promise as Promise<T>;
  const promise = call();
  inFlight.set(key, { at: now, promise });
  promise.catch(() => {
    if (inFlight.get(key)?.promise === promise) inFlight.delete(key);
  });
  return promise;
}

export function __resetSharedByKeyForTests(): void {
  inFlight.clear();
}
